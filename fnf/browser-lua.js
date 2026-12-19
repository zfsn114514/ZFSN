/*
 * Browser Lua runtime for Psych Engine HTML5.
 *
 * Uses Fengari (Lua 5.3 VM in JavaScript). This is a compatibility runtime,
 * not LuaJIT: 5.1-only constructs such as setfenv/getfenv are not emulated.
 * The bridge below exposes the PsychLua API surface implemented by
 * BrowserFunkinLua.hx; unsupported names are deliberately not registered.
 */
(function (global) {
    'use strict';

    var F = global.fengari;
    if (!F) {
        console.error('[FNFWebLua] fengari-web.js was not loaded before browser-lua.js');
        return;
    }

    var lua = F.lua;
    var lauxlib = F.lauxlib;
    var lualib = F.lualib;
    var to_luastring = F.to_luastring;
    var to_jsstring = F.to_jsstring;

    var API_NAMES = [
        'makeLuaSprite', 'makeAnimatedLuaSprite', 'makeGraphic',
        'addLuaSprite', 'removeLuaSprite', 'addAnimationByPrefix',
        'playAnim', 'setProperty', 'getProperty',
        'setPropertyFromClass', 'getPropertyFromClass',
        'setScrollFactor', 'setObjectCamera', 'setBlendMode',
        'doTweenX', 'doTweenY', 'doTweenAlpha', 'doTweenZoom',
        'runTimer', 'cancelTimer', 'triggerEvent',
        'cameraFlash', 'cameraFade', 'playSound', 'playMusic',
        'getRandomInt', 'getRandomFloat',
        'addScore', 'addMisses', 'addHits', 'setScore',
        'getScore', 'getMisses', 'getHits', 'setMisses', 'setHits',
        'getHealth', 'setHealth', 'addHealth',
        'getSongPosition', 'setRatingName', 'setRatingFC',
        'setGraphicSize', 'scaleObject', 'screenCenter', 'updateHitbox',
        'getObjectOrder', 'setObjectOrder', 'luaSpriteExists',
        'precacheImage', 'precacheSound', 'precacheMusic',
        'getCharacterX', 'getCharacterY', 'setCharacterX', 'setCharacterY',
        'characterDance', 'cameraShake',
        'getMouseX', 'getMouseY', 'mouseClicked', 'mousePressed', 'mouseReleased',
        'getMidpointX', 'getMidpointY', 'getGraphicMidpointX', 'getGraphicMidpointY',
        'getScreenPositionX', 'getScreenPositionY',
        'startCountdown', 'endSong', 'restartSong', 'exitSong',
        'getRunningScripts', 'addLuaScript', 'removeLuaScript', 'callScript',
        'setVar', 'getVar',
        'loadGraphic', 'loadFrames', 'addAnimation', 'addOffset',
        'setHealthBarColors', 'setTimeBarColors', 'objectsOverlap', 'getPixelColor',
        'cameraSetTarget',
        'debugPrint'
    ];

    var PRELUDE = [
        'unpack = table.unpack',
        'loadstring = load',
        'math.pow = function(a, b) return a ^ b end',
        'table.getn = function(t) return #t end',
        'string.gfind = string.gmatch'
    ].join('\n');

    var MAX_SOURCE_BYTES = 2 * 1024 * 1024;
    var MAX_EXECUTION_MS = 2000;
    var MAX_TABLE_ENTRIES = 4096;
    var MAX_TABLE_DEPTH = 8;

    function sandboxGlobals(L) {
        // Fengari's io/package/debug libraries expose host capabilities that a
        // mod script must never receive in the browser. os is reduced to the
        // deterministic clock functions used by Psych modcharts.
        ['io', 'package', 'debug', 'dofile', 'loadfile'].forEach(function (name) {
            lua.lua_pushnil(L);
            lua.lua_setglobal(L, name);
        });

        lua.lua_getglobal(L, 'os');
        if (lua.lua_istable(L, -1)) {
            ['execute', 'exit', 'remove', 'rename', 'tmpname', 'setlocale', 'getenv'].forEach(function (name) {
                lua.lua_pushnil(L);
                lua.lua_setfield(L, -2, name);
            });
        }
        lua.lua_pop(L, 1);
    }

    function installExecutionLimit(L) {
        var deadline = 0;
        var hook = function (state) {
            if (deadline > 0 && Date.now() > deadline) {
                deadline = 0;
                lauxlib.luaL_error(state, 'execution time limit exceeded');
            }
        };
        lua.lua_sethook(L, hook, lua.LUA_MASKCOUNT, 10000);
        return {
            begin: function () { deadline = Date.now() + MAX_EXECUTION_MS; },
            end: function () { deadline = 0; }
        };
    }

    function luaTypeName(L, idx) {
        var t = lua.lua_type(L, idx);
        switch (t) {
            case lua.LUA_TNIL: return 'nil';
            case lua.LUA_TBOOLEAN: return 'boolean';
            case lua.LUA_TNUMBER: return 'number';
            case lua.LUA_TSTRING: return 'string';
            case lua.LUA_TTABLE: return 'table';
            case lua.LUA_TFUNCTION: return 'function';
            default: return 'userdata';
        }
    }

    function readTable(L, idx, depth) {
        var abs = lua.lua_absindex(L, idx);
        var array = [];
        var object = {};
        var numericKeys = 0;
        var stringKeys = 0;
        var maxNumeric = 0;
        var entries = 0;

        lua.lua_pushnil(L);
        while (lua.lua_next(L, abs) !== 0) {
            entries++;
            if (entries > MAX_TABLE_ENTRIES) {
                lua.lua_pop(L, 2);
                return null;
            }
            var key = readValue(L, -2, depth + 1);
            var value = readValue(L, -1, depth + 1);
            if (typeof key === 'number' && isFinite(key) && Math.floor(key) === key) {
                numericKeys++;
                if (key > maxNumeric) maxNumeric = key;
                array[key - 1] = value;
            } else {
                stringKeys++;
                object[String(key)] = value;
            }
            lua.lua_pop(L, 1);
        }

        if (stringKeys === 0 && numericKeys > 0 && maxNumeric === numericKeys) {
            return array;
        }

        // Mixed or string-keyed table: return an object, but keep array entries
        // addressable by their numeric keys.
        for (var i = 0; i < array.length; i++) {
            if (i in array) object[i + 1] = array[i];
        }
        return object;
    }

    function readValue(L, idx, depth) {
        depth = depth || 0;
        var t = lua.lua_type(L, idx);
        switch (t) {
            case lua.LUA_TNIL:
                return null;
            case lua.LUA_TBOOLEAN:
                return lua.lua_toboolean(L, idx);
            case lua.LUA_TNUMBER:
                if (lua.lua_isinteger && lua.lua_isinteger(L, idx)) return lua.lua_tointeger(L, idx);
                return lua.lua_tonumber(L, idx);
            case lua.LUA_TSTRING:
                return lua.lua_tojsstring(L, idx);
            case lua.LUA_TTABLE:
                if (depth >= MAX_TABLE_DEPTH) return null;
                return readTable(L, idx, depth);
            default:
                return null;
        }
    }

    function pushValue(L, value) {
        if (value === null || value === undefined) {
            lua.lua_pushnil(L);
        } else if (typeof value === 'boolean') {
            lua.lua_pushboolean(L, value);
        } else if (typeof value === 'number') {
            if (isFinite(value) && Math.floor(value) === value && Math.abs(value) <= 2147483647) {
                lua.lua_pushinteger(L, value);
            } else {
                lua.lua_pushnumber(L, value);
            }
        } else if (typeof value === 'string') {
            lua.lua_pushliteral(L, value);
        } else if (Array.isArray(value)) {
            lua.lua_createtable(L, value.length, 0);
            for (var i = 0; i < value.length; i++) {
                pushValue(L, value[i]);
                lua.lua_rawseti(L, -2, i + 1);
            }
        } else if (typeof value === 'object') {
            lua.lua_createtable(L, 0, 0);
            for (var key in value) {
                if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
                lua.lua_pushliteral(L, key);
                pushValue(L, value[key]);
                lua.lua_settable(L, -3);
            }
        } else {
            lua.lua_pushnil(L);
        }
    }

    function runLoadedChunk(L) {
        var status = lua.lua_pcall(L, 0, 0, 0);
        if (status !== lua.LUA_OK) {
            var message = lua.lua_tojsstring(L, -1);
            lua.lua_pop(L, 1);
            return message || ('Lua error status ' + status);
        }
        return null;
    }

    function create(scriptName, source, host) {
        source = typeof source === 'string' ? source : '';
        if (source.length > MAX_SOURCE_BYTES) {
            return {
                set: function () {}, get: function () { return null; },
                run: function () { return false; }, call: function () { return null; },
                close: function () {},
                lastError: 'script exceeds ' + MAX_SOURCE_BYTES + ' bytes'
            };
        }

        var L = lauxlib.luaL_newstate();
        lualib.luaL_openlibs(L);
        sandboxGlobals(L);
        var execution = installExecutionLimit(L);

        var preludeStatus = lauxlib.luaL_loadbuffer(L, to_luastring(PRELUDE), to_luastring(PRELUDE).length, '@browser-lua-prelude');
        if (preludeStatus !== lua.LUA_OK) {
            var preludeError = lua.lua_tojsstring(L, -1);
            lua.lua_pop(L, 1);
            return {
                set: function () {}, get: function () { return null; },
                run: function () { return false; }, call: function () { return null; },
                close: function () { lua.lua_close(L); },
                lastError: 'prelude: ' + preludeError
            };
        }
        var preludeRun = runLoadedChunk(L);
        if (preludeRun) {
            return {
                set: function () {}, get: function () { return null; },
                run: function () { return false; }, call: function () { return null; },
                close: function () { lua.lua_close(L); },
                lastError: 'prelude: ' + preludeRun
            };
        }

        API_NAMES.forEach(function (name) {
            lua.lua_pushcfunction(L, function (state) {
                var argc = lua.lua_gettop(state);
                var args = [];
                for (var i = 1; i <= argc; i++) args.push(readValue(state, i));
                var result;
                try {
                    result = host.callApi(name, args);
                } catch (e) {
                    var msg = (e && e.message) ? e.message : String(e);
                    lua.lua_pushliteral(state, name + ': ' + msg);
                    return lua.lua_error(state);
                }
                pushValue(state, result);
                return 1;
            });
            lua.lua_setglobal(L, name);
        });

        var sourceBytes = to_luastring(source);
        var loadStatus = lauxlib.luaL_loadbuffer(L, sourceBytes, sourceBytes.length, '@' + scriptName);
        var loadError = null;
        if (loadStatus !== lua.LUA_OK) {
            loadError = lua.lua_tojsstring(L, -1);
            lua.lua_pop(L, 1);
        }

        var runtime = {
            lastError: loadError || '',
            set: function (name, value) {
                if (!L) return;
                pushValue(L, value);
                lua.lua_setglobal(L, name);
            },
            get: function (name) {
                if (!L) return null;
                lua.lua_getglobal(L, name);
                var value = readValue(L, -1);
                lua.lua_pop(L, 1);
                return value;
            },
            run: function () {
                if (!L || loadError) return false;
                execution.begin();
                var error = runLoadedChunk(L);
                execution.end();
                runtime.lastError = error || '';
                return !error;
            },
            call: function (name, args) {
                if (!L) return null;
                lua.lua_getglobal(L, name);
                if (!lua.lua_isfunction(L, -1)) {
                    lua.lua_pop(L, 1);
                    return null;
                }
                var count = Array.isArray(args) ? args.length : 0;
                if (Array.isArray(args)) {
                    for (var i = 0; i < args.length; i++) pushValue(L, args[i]);
                }
                execution.begin();
                var status = lua.lua_pcall(L, count, 1, 0);
                execution.end();
                if (status !== lua.LUA_OK) {
                    runtime.lastError = lua.lua_tojsstring(L, -1) || ('Lua error status ' + status);
                    lua.lua_pop(L, 1);
                    return null;
                }
                var result = readValue(L, -1);
                lua.lua_pop(L, 1);
                return result;
            },
            close: function () {
                if (!L) return;
                lua.lua_close(L);
                L = null;
            }
        };
        return runtime;
    }

    global.FNFWebLua = {
        version: '0.1.0',
        luaVersion: 'Fengari Lua 5.3 (compatibility mode)',
        apiNames: API_NAMES.slice(),
        create: create
    };
})(typeof window !== 'undefined' ? window : globalThis);

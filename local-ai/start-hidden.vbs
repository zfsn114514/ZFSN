' 无窗口启动本地 AI 网关（开机/登录自启用）
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = "D:\ZFSNwebsite\local-ai"
sh.Run "cmd /c start.bat", 0, False

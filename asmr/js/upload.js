// ZF ASMR · 前台音频上传入口（已停用）
//
// 普通用户不再提供「我的音频」分类与前台上传面板：上传 / 管理仅在管理员后台进行，
// 后端对 POST /api/asmr/uploads、GET /api/asmr/uploads 等非管理员请求一律 403。
// 本模块不再请求 /api/asmr/library 或 /api/asmr/uploads，也不注册任何分类渲染器。
// 保留空的 initUpload 以兼容旧挂载点；自定义工具的通用音频实例由 cms.js 提供。

/** 兼容旧挂载点：空操作，不做任何网络请求或 UI 挂载。 */
export async function initUpload() {
  /* no-op */
}

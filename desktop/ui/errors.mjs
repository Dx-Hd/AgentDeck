export function formatIpcError(error, fallback = '操作未完成。') {
  return String(error?.message || error || fallback)
    .replace(/^Error invoking remote method '[^']+':\s*/, '')
    .replace(/^Error:\s*/, '');
}

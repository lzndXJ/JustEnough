export function fileSize(file: File) {
  if (file.size < 1024) return file.size + ' B'
  if (file.size < 1024 ** 2) return Math.round(file.size / 1024) + ' KB'
  return (file.size / 1024 ** 2).toFixed(1) + ' MB'
}

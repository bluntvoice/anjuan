// One policy module is used by both the native HTML client and the server.
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 20;
export function newPasswordError(password) {
  if (typeof password !== 'string' || !password.isWellFormed()) return '请输入有效的 Unicode 密码';
  const length = Array.from(password).length;
  return length < PASSWORD_MIN || length > PASSWORD_MAX ? '密码长度须为 8–20 个字符' : '';
}

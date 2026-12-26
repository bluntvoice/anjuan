export function identityError(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}

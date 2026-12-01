/** Lỗi nghiệp vụ có HTTP status + thông báo tiếng Việt an toàn để hiển thị. */
export class AppError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {Record<string,string>} [fields]  lỗi theo từng trường (422)
   */
  constructor(status, code, message, fields = undefined) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export const notFound = (what = 'Dữ liệu') => new AppError(404, 'NOT_FOUND', `${what} không tồn tại`);
export const conflict = (msg) => new AppError(409, 'CONFLICT', msg);
export const invalid = (msg, fields) => new AppError(422, 'VALIDATION', msg, fields);
export const tooMany = (msg) => new AppError(429, 'RATE_LIMITED', msg);

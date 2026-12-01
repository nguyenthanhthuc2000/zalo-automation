// Ba loại lỗi chuẩn hóa để worker quyết định (docs/ARCHITECTURE.md §3).

/** Phiên Zalo không còn hợp lệ → tạm dừng toàn bộ, cần quét QR lại. */
export class AuthExpiredError extends Error {
  constructor(message = 'Phiên Zalo đã hết hạn', { cause, code = null } = {}) {
    super(message, { cause });
    this.name = 'AuthExpiredError';
    this.code = code;
  }
}

/** Zalo trả lỗi rõ ràng: tin chắc chắn KHÔNG được gửi. */
export class DeliveryRejectedError extends Error {
  constructor(message, { cause, code = null } = {}) {
    super(message, { cause });
    this.name = 'DeliveryRejectedError';
    this.code = code;
  }
}

/** Không biết tin đã tới hay chưa (timeout, mất kết nối…) → KHÔNG retry. */
export class DeliveryUncertainError extends Error {
  constructor(message, { cause, code = null } = {}) {
    super(message, { cause });
    this.name = 'DeliveryUncertainError';
    this.code = code;
  }
}

/** Adapter chưa có phiên đăng nhập trong process này. */
export class NotConnectedError extends Error {
  constructor(message = 'Chưa kết nối Zalo') {
    super(message);
    this.name = 'NotConnectedError';
  }
}

export class TimeoutError extends Error {
  constructor(ms) {
    super(`Quá thời gian chờ ${ms} ms`);
    this.name = 'TimeoutError';
  }
}

/** Chạy promise với timeout. Promise gốc vẫn tiếp tục chạy nền (không hủy được). */
export function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new TimeoutError(ms)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

// Nhãn tiếng Việt cho trạng thái (dùng trong view).

export const JOB_STATUS = {
  pending: { text: 'Chờ gửi', cls: 'secondary' },
  sending: { text: 'Đang gửi', cls: 'info' },
  sent: { text: 'Đã gửi', cls: 'success' },
  failed: { text: 'Thất bại', cls: 'danger' },
  uncertain: { text: 'Không chắc chắn', cls: 'warning' },
  cancelled: { text: 'Đã hủy', cls: 'secondary' },
};

export const ZALO_STATUS = {
  disconnected: { text: 'Chưa kết nối', cls: 'secondary' },
  connecting: { text: 'Đang kết nối', cls: 'info' },
  connected: { text: 'Đã kết nối', cls: 'success' },
  expired: { text: 'Hết phiên', cls: 'danger' },
  error: { text: 'Lỗi', cls: 'danger' },
};

export const PAUSED_REASON = {
  manual: 'Tạm dừng thủ công',
  auth_expired: 'Phiên Zalo hết hạn',
  group_unapproved: 'Nhóm bị bỏ duyệt',
  group_left: 'Không còn trong nhóm',
  too_many_failures: 'Lỗi liên tiếp nhiều lần',
};

export const JOB_KIND = { scheduled: 'Theo lịch', manual: 'Gửi thử' };

export function intervalText(minutes) {
  const m = Number(minutes);
  if (!m) return '';
  if (m % 1440 === 0) return `${m / 1440} ngày`;
  if (m % 60 === 0) return `${m / 60} giờ`;
  if (m > 60) return `${Math.floor(m / 60)} giờ ${m % 60} phút`;
  return `${m} phút`;
}

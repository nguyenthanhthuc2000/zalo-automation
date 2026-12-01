// Middleware xác thực + tiện ích cho controller.

export function requireAuth(req, res, next) {
  if (req.session?.user) return next();
  if (req.path.startsWith('/api/') || req.originalUrl.startsWith('/api/')) {
    return res.status(401).json({ error: { code: 'UNAUTHENTICATED', message: 'Phiên đăng nhập đã hết. Đăng nhập lại.' } });
  }
  return res.redirect(302, '/login');
}

/** Ngữ cảnh người thao tác cho service (ghi audit). */
export function actor(req) {
  return { userId: req.session.user.id, ip: req.ip ?? null };
}

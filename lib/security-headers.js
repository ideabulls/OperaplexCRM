// Phase 1.1 B2: no other website may show the CRM in a frame. OAuth pages
// also leak no referrer, are never sniffed and never cached.

function securityHeaders(req, res, next) {
  res.set('X-Frame-Options', 'DENY');
  res.set('Content-Security-Policy', "frame-ancestors 'none'");
  if (req.path.startsWith('/oauth/')) {
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'no-store');
  }
  next();
}

module.exports = { securityHeaders };

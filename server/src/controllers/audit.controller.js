export function createAuditController(service) {
  return {
    async listLogs(req, res, next) {
      try {
        const logs = await service.listAuditLogs({
          branchId: req.user.branchId ?? 1,
          action: req.query.action,
          entityType: req.query.entityType,
          limit: req.query.limit,
          offset: req.query.offset,
        });
        res.json({ logs });
      } catch (error) {
        next(error);
      }
    },
  };
}

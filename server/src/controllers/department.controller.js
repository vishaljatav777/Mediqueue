export function createDepartmentController(service) {
  return {
    async listPublic(_req, res, next) {
      try {
        const departments = await service.listDepartments({ includeInactive: false });
        res.json({ departments });
      } catch (error) {
        next(error);
      }
    },

    async listAll(_req, res, next) {
      try {
        const departments = await service.listDepartments({ includeInactive: true });
        res.json({ departments });
      } catch (error) {
        next(error);
      }
    },

    async create(req, res, next) {
      try {
        const department = await service.createDepartment({
          code: req.body.code,
          name: req.body.name,
          actor: req.user,
          ipAddress: req.ip,
        });
        res.status(201).json({ department });
      } catch (error) {
        next(error);
      }
    },

    async update(req, res, next) {
      try {
        const department = await service.updateDepartment({
          id: req.params.id,
          name: req.body.name,
          isActive: req.body.isActive,
          actor: req.user,
          ipAddress: req.ip,
        });
        res.json({ department });
      } catch (error) {
        next(error);
      }
    },
  };
}

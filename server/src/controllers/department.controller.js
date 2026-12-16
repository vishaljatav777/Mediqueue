export function createDepartmentController(service, doctorService = null) {
  return {
    async listPublic(req, res, next) {
      try {
        const departments = await service.listDepartments({
          branchId: req.query.branchId,
          branchCode: req.query.branchCode,
          includeInactive: false,
        });
        res.json({ departments });
      } catch (error) {
        next(error);
      }
    },

    async listAll(req, res, next) {
      try {
        const departments = await service.listDepartments({
          branchId: req.user.branchId ?? 1,
          includeInactive: true,
        });
        res.json({ departments });
      } catch (error) {
        next(error);
      }
    },

    async listDoctors(req, res, next) {
      try {
        const doctors = await doctorService.listDoctors({
          departmentId: req.params.id,
          actor: req.user,
        });
        res.json({ doctors });
      } catch (error) {
        next(error);
      }
    },

    async create(req, res, next) {
      try {
        const department = await service.createDepartment({
          branchId: req.body.branchId,
          code: req.body.code,
          name: req.body.name,
          assignmentMode: req.body.assignmentMode,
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
          assignmentMode: req.body.assignmentMode,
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

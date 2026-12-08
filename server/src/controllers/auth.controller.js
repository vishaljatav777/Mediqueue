export function createAuthController(service) {
  return {
    async login(req, res, next) {
      try {
        const result = await service.loginStaff({
          email: req.body.email,
          password: req.body.password,
          ipAddress: req.ip,
        });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },

    async me(req, res, next) {
      try {
        const user = await service.getCurrentStaff(req.user.id);
        res.json({ user });
      } catch (error) {
        next(error);
      }
    },

    async listStaff(_req, res, next) {
      try {
        const staff = await service.listStaffUsers();
        res.json({ staff });
      } catch (error) {
        next(error);
      }
    },

    async createStaff(req, res, next) {
      try {
        const user = await service.createStaffUser({
          fullName: req.body.fullName,
          email: req.body.email,
          password: req.body.password,
          role: req.body.role,
          departmentId: req.body.departmentId ?? null,
          actor: req.user,
          ipAddress: req.ip,
        });
        res.status(201).json({ user });
      } catch (error) {
        next(error);
      }
    },

    async updateStaffStatus(req, res, next) {
      try {
        const user = await service.updateStaffActiveStatus({
          targetUserId: req.params.id,
          isActive: req.body.isActive,
          actor: req.user,
          ipAddress: req.ip,
        });
        res.json({ user });
      } catch (error) {
        next(error);
      }
    },
  };
}

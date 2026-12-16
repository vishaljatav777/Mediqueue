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

    async logout(req, res, next) {
      try {
        const result = await service.logoutCurrentSession({
          actor: req.user,
          ipAddress: req.ip,
        });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },

    async logoutAll(req, res, next) {
      try {
        const result = await service.logoutAllSessions({
          actor: req.user,
          ipAddress: req.ip,
        });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },

    async changePassword(req, res, next) {
      try {
        const result = await service.changeOwnPassword({
          currentPassword: req.body.currentPassword,
          newPassword: req.body.newPassword,
          actor: req.user,
          ipAddress: req.ip,
        });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },

    async listStaff(req, res, next) {
      try {
        const staff = await service.listStaffUsers({ branchId: req.user.branchId ?? 1 });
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
          specialization: req.body.specialization ?? null,
          qualification: req.body.qualification ?? null,
          roomNumber: req.body.roomNumber ?? null,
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

    async resetPassword(req, res, next) {
      try {
        const user = await service.resetStaffPassword({
          targetUserId: req.params.id,
          newPassword: req.body.newPassword,
          actor: req.user,
          ipAddress: req.ip,
        });
        res.json({ user });
      } catch (error) {
        next(error);
      }
    },

    async revokeTokens(req, res, next) {
      try {
        const result = await service.revokeStaffTokens({
          targetUserId: req.params.id,
          actor: req.user,
          ipAddress: req.ip,
        });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  };
}

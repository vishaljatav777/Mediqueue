export function createDoctorController(service) {
  return {
    async list(req, res, next) {
      try {
        const doctors = await service.listDoctors({
          branchId: req.query.branchId,
          departmentId: req.query.departmentId,
          availabilityStatus: req.query.availabilityStatus,
          includeInactive: req.query.includeInactive,
          actor: req.user,
        });
        res.json({ doctors });
      } catch (error) {
        next(error);
      }
    },

    async getById(req, res, next) {
      try {
        const doctor = await service.getDoctorById({
          doctorProfileId: req.params.id,
          actor: req.user,
        });
        res.json({ doctor });
      } catch (error) {
        next(error);
      }
    },

    async updateProfile(req, res, next) {
      try {
        const doctor = await service.updateDoctorProfile({
          doctorProfileId: req.params.id,
          departmentId: req.body.departmentId,
          specialization: req.body.specialization,
          qualification: req.body.qualification,
          roomNumber: req.body.roomNumber,
          isAcceptingWalkIns: req.body.isAcceptingWalkIns,
          isActive: req.body.isActive,
          actor: req.user,
          ipAddress: req.ip,
        });
        res.json({ doctor });
      } catch (error) {
        next(error);
      }
    },

    async updateAvailability(req, res, next) {
      try {
        const result = await service.updateDoctorAvailability({
          targetDoctorProfileId: req.params.id,
          availabilityStatus: req.body.availabilityStatus,
          reason: req.body.reason,
          isAcceptingWalkIns: req.body.isAcceptingWalkIns,
          actor: req.user,
          ipAddress: req.ip,
        });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },

    async updateOwnAvailability(req, res, next) {
      try {
        const result = await service.updateDoctorAvailability({
          targetDoctorProfileId: null,
          availabilityStatus: req.body.availabilityStatus,
          reason: req.body.reason,
          isAcceptingWalkIns: req.body.isAcceptingWalkIns,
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

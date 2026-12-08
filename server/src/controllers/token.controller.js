export function createTokenController(service) {
  return {
    async listPublicQueues(req, res, next) {
      try {
        const result = await service.listPublicQueues({
          departmentId: req.query.departmentId,
        });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },

    async trackPublicToken(req, res, next) {
      try {
        const result = await service.trackPublicToken({
          tokenNumber: req.query.tokenNumber,
        });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },

    async listStaffTokens(req, res, next) {
      try {
        const tokens = await service.listStaffTokens({
          departmentId: req.query.departmentId,
          status: req.query.status,
          date: req.query.date,
          actor: req.user,
        });
        res.json({ tokens });
      } catch (error) {
        next(error);
      }
    },

    async issueToken(req, res, next) {
      try {
        const token = await service.issueToken({
          departmentId: req.body.departmentId,
          patientName: req.body.patientName,
          patientPhone: req.body.patientPhone,
          priority: req.body.priority,
          notes: req.body.notes,
          actor: req.user,
          ipAddress: req.ip,
        });
        res.status(201).json({ token });
      } catch (error) {
        next(error);
      }
    },

    async callNextToken(req, res, next) {
      try {
        const token = await service.callNextToken({
          departmentId: req.body.departmentId,
          actor: req.user,
          ipAddress: req.ip,
        });
        res.json({ token });
      } catch (error) {
        next(error);
      }
    },

    async updateTokenStatus(req, res, next) {
      try {
        const token = await service.updateTokenStatus({
          tokenId: req.params.id,
          status: req.body.status,
          assignedDoctorId: req.body.assignedDoctorId,
          notes: req.body.notes,
          actor: req.user,
          ipAddress: req.ip,
        });
        res.json({ token });
      } catch (error) {
        next(error);
      }
    },
  };
}

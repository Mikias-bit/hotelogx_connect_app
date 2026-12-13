import { prisma } from '../../config/database.js';
import { successResponse, errorResponse } from '../../utils/response.js';
import { knowledgeGroups, validateEntry } from './knowledgePolicy.js';

export function knowledgeManagement(db = prisma) {
  const run = fn => async (req, res, next) => {
    if (!req.user?.hotelId || req.user.role !== 'manager') return errorResponse(res, 'Manager access required', 403);
    try { return successResponse(res, await fn(req)); }
    catch (error) { if (error.statusCode) return errorResponse(res, error.message, error.statusCode); next(error); }
  };
  const missing = () => { throw Object.assign(new Error('Knowledge record not found'), { statusCode: 404 }); };
  return {
    list: run(async req => ({ groups: knowledgeGroups,
      entries: await db.knowledgeEntry.findMany({ where: { hotelId: req.user.hotelId }, orderBy: { updatedAt: 'desc' } }),
      gaps: await db.knowledgeGap.findMany({ where: { hotelId: req.user.hotelId, status: 'open' }, orderBy: { occurrences: 'desc' }, take: 100 }) })),
    save: run(async req => {
      const data = validateEntry(req.body, req.user);
      if (!req.params.id) return db.knowledgeEntry.create({ data: { ...data, hotelId: req.user.hotelId } });
      const changed = await db.knowledgeEntry.updateMany({ where: { id: req.params.id, hotelId: req.user.hotelId, version: Number(req.body.version) || 0 }, data: { ...data, version: { increment: 1 } } });
      if (!changed.count) throw Object.assign(new Error('The entry changed or is no longer available. Reload before saving.'), { statusCode: 409 });
      return db.knowledgeEntry.findFirst({ where: { id: req.params.id, hotelId: req.user.hotelId } });
    }),
    remove: run(async req => {
      const changed = await db.knowledgeEntry.deleteMany({ where: { id: req.params.id, hotelId: req.user.hotelId } });
      if (!changed.count) missing();
      return { id: req.params.id };
    }),
    approveGap: run(async req => db.$transaction(async tx => {
      const gap = await tx.knowledgeGap.findFirst({ where: { id: req.params.id, hotelId: req.user.hotelId, status: 'open' } });
      if (!gap) missing();
      const data = validateEntry({ kind: 'faq', category: req.body.category || gap.category, title: gap.question.slice(0, 160), content: req.body.answer, aliases: [gap.question], status: 'approved', audience: 'guest' }, req.user);
      // Claim inside the transaction so repeated approval cannot create duplicate answers.
      const changed = await tx.knowledgeGap.updateMany({ where: { id: gap.id, hotelId: req.user.hotelId, status: 'open' }, data: { status: 'answered' } });
      if (!changed.count) missing();
      const entry = await tx.knowledgeEntry.create({ data: { ...data, hotelId: req.user.hotelId } });
      await tx.knowledgeGap.update({ where: { id: gap.id }, data: { answerEntryId: entry.id } });
      return entry;
    })),
    dismissGap: run(async req => {
      const changed = await db.knowledgeGap.updateMany({ where: { id: req.params.id, hotelId: req.user.hotelId }, data: { status: 'dismissed' } });
      if (!changed.count) missing();
      return { id: req.params.id };
    }),
  };
}

export async function updateStaffContact(db, actor, id, input) {
  const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
  if (!actor?.hotelId || actor.role !== 'manager') fail('Hotel manager access required', 403);
  if (typeof input?.title !== 'string' || !input.title.trim() || input.title.length > 100 || typeof input.phone !== 'string' || typeof input.whatsapp !== 'boolean') fail('Enter a job title, phone number and WhatsApp preference');
  const phone = input.phone.replace(/[+\s()-]/g, '');
  if ((phone && !/^\d{8,15}$/.test(phone)) || (input.whatsapp && !phone)) fail('Enter a valid international WhatsApp number, including country code');
  const user = await db.user.findFirst({ where: { id, hotelId: actor.hotelId } });
  if (!user) fail('Staff account not found', 404);
  if (input.whatsapp) {
    const others = await db.user.findMany({ where: { hotelId: actor.hotelId, whatsapp: true, id: { not: id } }, select: { phone: true } });
    if (others.some(other => other.phone.replace(/[+\s()-]/g, '') === phone)) fail('This WhatsApp number is already assigned to another team account', 409);
  }
  await db.user.updateMany({ where: { id, hotelId: actor.hotelId }, data: { title: input.title.trim(), phone: phone ? `+${phone}` : '', whatsapp: input.whatsapp } });
  return { id, title: input.title.trim(), phone: phone ? `+${phone}` : '', whatsapp: input.whatsapp };
}

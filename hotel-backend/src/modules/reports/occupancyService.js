export async function readOccupancy(db, user, now = new Date()) {
  if (!user?.hotelId || !['manager', 'front-office'].includes(user.role)) {
    throw Object.assign(new Error('Dashboard count access denied'), { status: 403 });
  }
  const hotel = await db.hotel.findUnique({ where: { id: user.hotelId }, select: { timezone: true } });
  const timezone = hotel?.timezone || 'Europe/Amsterdam';
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  const where = { hotelId: user.hotelId, kind: 'occupancy', reportDate: { lte: today } };
  const orderBy = [{ reportDate: 'desc' }, { generatedAt: 'desc' }, { receivedAt: 'desc' }];
  const latest = await db.dailyReport.findFirst({ where, orderBy });
  const complete = latest?.status === 'complete' ? latest : await db.dailyReport.findFirst({ where: { ...where, status: 'complete' }, orderBy });
  const source = await db.dailyReportSource.findUnique({ where: { hotelId: user.hotelId }, select: { enabled: true } });
  const currentDay = complete?.reportDate === today;
  const age = complete ? now.getTime() - new Date(complete.generatedAt).getTime() : Infinity;
  const stale = !source?.enabled || !currentDay || age > 10 * 60 * 1000 || latest?.status === 'failed';
  const row = currentDay ? complete.rows[0] : null;
  return {
    today, timezone, unit: 'stays', stale, status: !complete ? 'unavailable' : stale ? 'stale' : 'current',
    generatedAt: complete?.generatedAt || null, receivedAt: complete?.receivedAt || null,
    latestRunFailed: latest?.status === 'failed', refreshIntervalSeconds: 300,
    counts: row ? { arrivals: row.arrivals, departures: row.departures, inHouse: row.inHouse } : null,
  };
}

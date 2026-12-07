import { formatSubscription, isSampleSubscription } from './billingData.js';
import { prisma } from '../../config/database.js';
import { successResponse, errorResponse } from '../../utils/response.js';

const VALID_PLANS = ['starter', 'pro', 'enterprise'];
const VALID_CYCLES = ['monthly', 'yearly'];

const PLAN_PRICE_MAP = {
  starter: 5.0,
  pro: 7.0,
  enterprise: 9.5,
};

export const getSubscription = async (req, res, next) => {
  try {
    const hotelId = req.user?.hotelId;
    if (!hotelId) return errorResponse(res, 'Missing hotel identification', 401);

    let subscription = await prisma.subscription.findUnique({
      where: { hotelId },
      include: {
        invoices: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    const formatted = formatSubscription(subscription);

    return successResponse(res, formatted, 'Subscription retrieved successfully');
  } catch (error) {
    next(error);
  }
};

export const updateSubscription = async (req, res, next) => {
  try {
    const hotelId = req.user?.hotelId;
    if (!hotelId) {
      return errorResponse(res, 'Unauthorized - Missing hotel identification', 401);
    }

    const { plan, billingCycle, rooms } = req.body;

    const dataToUpdate = {};

    if (plan !== undefined) {
      if (!VALID_PLANS.includes(plan)) {
        return errorResponse(res, `Invalid plan. Allowed plans: ${VALID_PLANS.join(', ')}`, 400);
      }
      dataToUpdate.plan = plan;
      dataToUpdate.pricePerRoom = PLAN_PRICE_MAP[plan] || 7.0;
    }

    if (billingCycle !== undefined) {
      if (!VALID_CYCLES.includes(billingCycle)) {
        return errorResponse(res, `Invalid billingCycle. Allowed cycles: ${VALID_CYCLES.join(', ')}`, 400);
      }
      dataToUpdate.billingCycle = billingCycle;
    }

    if (rooms !== undefined && Number(rooms) > 0) {
      dataToUpdate.rooms = Number(rooms);
    }

    const hotel = await prisma.hotel.findUnique({ where: { id: hotelId } });
    const hotelRooms = hotel?.roomsCount || 0;

    const updated = await prisma.subscription.upsert({
      where: { hotelId },
      update: dataToUpdate,
      create: {
        hotelId,
        plan: plan || 'pro',
        billingCycle: billingCycle || 'monthly',
        pricePerRoom: PLAN_PRICE_MAP[plan || 'pro'] || 7.0,
        rooms: Number(rooms) || hotelRooms,
        status: 'Not configured',
        seatsUsed: 0,
        startedOn: '',
        renewsOn: '',
        paymentBrand: null,
        paymentLast4: null,
        paymentExpiry: null,
        paymentHolder: null,
      },
      include: {
        invoices: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    const formatted = formatSubscription(updated);

    return successResponse(res, formatted, 'Subscription updated successfully');
  } catch (error) {
    next(error);
  }
};

export const getInvoices = async (req, res, next) => {
  try {
    const hotelId = req.user?.hotelId;
    if (!hotelId) return errorResponse(res, 'Missing hotel identification', 401);

    const subscription = await prisma.subscription.findUnique({ where: { hotelId } });
    const invoices = await prisma.invoice.findMany({
      where: { hotelId },
      orderBy: { createdAt: 'desc' },
    });

    return successResponse(res, isSampleSubscription(subscription) ? invoices.filter(i => i.providerInvoiceId || !['INV-2026-06', 'INV-2026-07', 'INV-2026-08'].includes(i.number)) : invoices, 'Invoices retrieved successfully');
  } catch (error) {
    next(error);
  }
};

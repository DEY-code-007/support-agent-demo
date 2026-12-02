// Fictional store data for "Northwind Roasters". Dates are relative to "now" so the
// demo scenarios (an order in transit, a recent grinder delivery, an old order outside
// the return window) stay valid whenever the app is started.

export interface Product {
  sku: string;
  name: string;
  kind: 'coffee' | 'equipment';
  price: number;
}

export interface LineItem {
  sku: string;
  name: string;
  quantity: number;
  price: number;
}

export type OrderStatus = 'processing' | 'shipped' | 'delivered';

export interface Order {
  number: string;
  customerId: string;
  email: string;
  placedAt: string;
  status: OrderStatus;
  deliveredAt?: string;
  items: LineItem[];
  total: number;
  trackingNumber?: string;
}

export interface Customer {
  id: string;
  name: string;
  email: string;
}

export type SubscriptionStatus = 'active' | 'paused';

export interface Subscription {
  id: string;
  customerId: string;
  product: string;
  quantity: number;
  frequencyWeeks: number;
  status: SubscriptionStatus;
  nextDelivery: string;
  pausedUntil?: string;
}

export interface ShipmentEvent {
  at: string;
  location: string;
  description: string;
}

export interface Shipment {
  trackingNumber: string;
  carrier: string;
  status: 'label_created' | 'in_transit' | 'out_for_delivery' | 'delivered';
  estimatedDelivery: string;
  events: ShipmentEvent[];
}

export interface KnowledgeArticle {
  id: string;
  title: string;
  tags: string[];
  body: string;
  /** The short, customer-facing answer the agent can quote. */
  answer: string;
}

export interface ReturnRecord {
  id: string;
  orderNumber: string;
  sku: string;
  reason: string;
  condition: 'damaged' | 'unopened' | 'changed_mind';
  resolution: 'refund' | 'replacement';
  refundAmount: number;
  labelUrl: string;
  createdAt: string;
}

export interface StoreSeed {
  products: Product[];
  customers: Customer[];
  orders: Order[];
  subscriptions: Subscription[];
  shipments: Shipment[];
  knowledge: KnowledgeArticle[];
  returns: ReturnRecord[];
}

const DAY = 24 * 60 * 60 * 1000;

function daysFromNow(days: number, hour = 10): string {
  const d = new Date(Date.now() + days * DAY);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
}

export function createSeed(): StoreSeed {
  const products: Product[] = [
    { sku: 'NW-GUJI-340', name: 'Guji Natural, Ethiopia (340 g)', kind: 'coffee', price: 19 },
    { sku: 'NW-HUILA-340', name: 'Huila Pink Bourbon, Colombia (340 g)', kind: 'coffee', price: 21 },
    { sku: 'NW-HOUSE-340', name: 'House Espresso Blend (340 g)', kind: 'coffee', price: 16 },
    { sku: 'NW-DECAF-340', name: 'Sugarcane Decaf, Colombia (340 g)', kind: 'coffee', price: 18 },
    { sku: 'NW-GRINDER-LUMEN', name: 'Lumen Burr Grinder', kind: 'equipment', price: 189 },
    { sku: 'NW-POUROVER-KIT', name: 'Pour-over Starter Kit', kind: 'equipment', price: 54 },
  ];

  const customers: Customer[] = [
    { id: 'cus_maya', name: 'Maya Chen', email: 'maya.chen@example.com' },
    { id: 'cus_jonas', name: 'Jonas Weber', email: 'jonas.weber@example.com' },
  ];

  const orders: Order[] = [
    {
      number: '1042',
      customerId: 'cus_maya',
      email: 'maya.chen@example.com',
      placedAt: daysFromNow(-3, 8),
      status: 'shipped',
      items: [
        { sku: 'NW-GUJI-340', name: 'Guji Natural, Ethiopia (340 g)', quantity: 2, price: 19 },
        { sku: 'NW-HUILA-340', name: 'Huila Pink Bourbon, Colombia (340 g)', quantity: 1, price: 21 },
      ],
      total: 59,
      trackingNumber: 'PP48213907NW',
    },
    {
      number: '1038',
      customerId: 'cus_maya',
      email: 'maya.chen@example.com',
      placedAt: daysFromNow(-9, 9),
      status: 'delivered',
      deliveredAt: daysFromNow(-5, 15),
      items: [{ sku: 'NW-GRINDER-LUMEN', name: 'Lumen Burr Grinder', quantity: 1, price: 189 }],
      total: 189,
      trackingNumber: 'PP47990211NW',
    },
    {
      number: '0991',
      customerId: 'cus_maya',
      email: 'maya.chen@example.com',
      placedAt: daysFromNow(-98, 9),
      status: 'delivered',
      deliveredAt: daysFromNow(-94, 13),
      items: [{ sku: 'NW-DECAF-340', name: 'Sugarcane Decaf, Colombia (340 g)', quantity: 2, price: 18 }],
      total: 36,
      trackingNumber: 'PP41022876NW',
    },
    {
      number: '1045',
      customerId: 'cus_jonas',
      email: 'jonas.weber@example.com',
      placedAt: daysFromNow(-1, 17),
      status: 'processing',
      items: [{ sku: 'NW-POUROVER-KIT', name: 'Pour-over Starter Kit', quantity: 1, price: 54 }],
      total: 54,
    },
  ];

  const subscriptions: Subscription[] = [
    {
      id: 'sub_maya_house',
      customerId: 'cus_maya',
      product: 'House Espresso Blend (340 g)',
      quantity: 2,
      frequencyWeeks: 2,
      status: 'active',
      nextDelivery: daysFromNow(6, 9),
    },
    {
      id: 'sub_jonas_guji',
      customerId: 'cus_jonas',
      product: 'Guji Natural, Ethiopia (340 g)',
      quantity: 1,
      frequencyWeeks: 4,
      status: 'paused',
      nextDelivery: daysFromNow(20, 9),
      pausedUntil: daysFromNow(20, 9),
    },
  ];

  const shipments: Shipment[] = [
    {
      trackingNumber: 'PP48213907NW',
      carrier: 'ParcelPoint',
      status: 'in_transit',
      estimatedDelivery: daysFromNow(2, 18),
      events: [
        { at: daysFromNow(-2, 16), location: 'Rotterdam roastery', description: 'Label created, parcel handed to carrier' },
        { at: daysFromNow(-1, 7), location: 'Utrecht hub', description: 'Arrived at sorting hub' },
        { at: daysFromNow(0, 5), location: 'Amsterdam depot', description: 'Departed hub, on the way to the local depot' },
      ],
    },
    {
      trackingNumber: 'PP47990211NW',
      carrier: 'ParcelPoint',
      status: 'delivered',
      estimatedDelivery: daysFromNow(-5, 18),
      events: [
        { at: daysFromNow(-8, 16), location: 'Rotterdam roastery', description: 'Label created' },
        { at: daysFromNow(-5, 15), location: 'Amsterdam', description: 'Delivered, signed by M. Chen' },
      ],
    },
    {
      trackingNumber: 'PP41022876NW',
      carrier: 'ParcelPoint',
      status: 'delivered',
      estimatedDelivery: daysFromNow(-94, 18),
      events: [{ at: daysFromNow(-94, 13), location: 'Amsterdam', description: 'Delivered to mailbox' }],
    },
  ];

  const knowledge: KnowledgeArticle[] = [
    {
      id: 'kb-shipping',
      title: 'Shipping times and costs',
      tags: ['shipping', 'delivery', 'how long', 'arrive', 'cost', 'free', 'international', 'carrier', 'days'],
      body: 'We roast Monday to Thursday and ship within 1 business day of roasting. Netherlands: 1-2 business days. EU: 2-5 business days. Shipping is free over €40, otherwise €4.90. All parcels go with ParcelPoint and include tracking.',
      answer:
        'We roast Monday to Thursday and ship within one business day of roasting. Delivery takes 1–2 business days in the Netherlands and 2–5 days elsewhere in the EU. Shipping is free over €40, otherwise it is €4.90, and every parcel is tracked.',
    },
    {
      id: 'kb-returns',
      title: 'Returns and refunds policy',
      tags: ['return', 'refund', 'money back', 'policy', 'window', 'days', 'opened', 'stale', 'exchange'],
      body: 'Equipment can be returned within 30 days of delivery. Damaged or faulty items within 30 days get a prepaid label and a full refund or replacement. Coffee is perishable: unopened bags can be returned within 14 days; opened coffee is not refundable, but if a bag tastes off we replace it within 30 days of delivery. Anything outside these windows needs a team member to review it.',
      answer:
        'Equipment can be returned within 30 days of delivery, and damaged items get a prepaid label plus a full refund or a replacement. Unopened coffee can be returned within 14 days; if an opened bag tastes off we replace it within 30 days. Anything outside those windows is reviewed by our team.',
    },
    {
      id: 'kb-subscriptions',
      title: 'Managing your coffee subscription',
      tags: ['subscription', 'skip', 'pause', 'frequency', 'cancel', 'deliver', 'every', 'weeks', 'change'],
      body: 'Subscriptions ship every 1, 2, 4 or 6 weeks. You can skip a delivery, pause for up to 12 weeks, or change the frequency at any time before 2 days ahead of the next shipment. Cancelling is always free.',
      answer:
        'Subscriptions can ship every 1, 2, 4 or 6 weeks. You can skip a delivery, pause for up to 12 weeks or change the frequency any time up to 2 days before the next shipment, and cancelling is free.',
    },
    {
      id: 'kb-grinding',
      title: 'Grind options',
      tags: ['grind', 'ground', 'espresso', 'filter', 'french press', 'moka', 'whole bean', 'aeropress', 'v60', 'grinding'],
      body: 'Every coffee is available as whole bean or ground for espresso, moka pot, AeroPress, filter/V60 or French press. Choose at checkout or in your subscription settings. We recommend whole bean for the best flavor; ground coffee is best within 2 weeks.',
      answer:
        'Every coffee comes whole bean or ground for espresso, moka pot, AeroPress, filter/V60 or French press. You pick the grind at checkout or in your subscription settings. Whole bean keeps its flavor longest; ground coffee is best within two weeks.',
    },
    {
      id: 'kb-freshness',
      title: 'Roast dates and freshness',
      tags: ['fresh', 'roast date', 'rest', 'degas', 'store', 'storage', 'best before'],
      body: 'Each bag shows its roast date. Filter roasts taste best 5-30 days after roasting, espresso 7-40 days. Store beans in the bag, sealed, away from light. Do not refrigerate.',
      answer:
        'Every bag is stamped with its roast date. Filter roasts taste best 5–30 days after roasting and espresso roasts 7–40 days. Keep the beans sealed in their bag, away from light, and skip the fridge.',
    },
  ];

  return { products, customers, orders, subscriptions, shipments, knowledge, returns: [] };
}

export type Locale = 'ar' | 'en';
const D = {
  app: ['نظام إدارة TBOO', 'TBOO Business Management'], dashboard: ['لوحة التحكم', 'Dashboard'], orders: ['الطلبات', 'Orders'], products: ['المنتجات', 'Products'],
  inventory: ['المخزون', 'Inventory'], customers: ['العملاء', 'Customers'], payments: ['المدفوعات والتحصيل', 'Payments & COD'], finance: ['المالية', 'Finance'],
  purchasing: ['المشتريات', 'Purchasing'], marketing: ['التسويق', 'Marketing'], settings: ['الإعدادات', 'Settings'], logout: ['تسجيل الخروج', 'Sign out'], login: ['تسجيل الدخول', 'Sign in'],
  email: ['البريد الإلكتروني', 'Email'], password: ['كلمة المرور', 'Password'], loading: ['جارٍ التحميل…', 'Loading…'], empty: ['لا توجد بيانات', 'No data'], save: ['حفظ', 'Save'], create: ['إنشاء', 'Create'],
  status: ['الحالة', 'Status'], total: ['الإجمالي', 'Total'], customer: ['العميل', 'Customer'], channel: ['القناة', 'Channel'], division: ['القسم', 'Division'], number: ['الرقم', 'Number'], date: ['التاريخ', 'Date'],
  newOrder: ['طلب جديد', 'New order'], search: ['بحث', 'Search'], phone: ['الهاتف', 'Phone'], name: ['الاسم', 'Name'], qty: ['الكمية', 'Qty'], price: ['السعر', 'Price'], paymentStatus: ['حالة الدفع', 'Payment'],
  confirm: ['تأكيد', 'Confirm'], cancel: ['إلغاء', 'Cancel'], prepare: ['بدء التجهيز', 'Start preparing'], ready: ['جاهز للشحن', 'Mark ready'], ship: ['شحن', 'Ship'], deliver: ['تسليم', 'Mark delivered'],
  refund: ['استرجاع مبلغ', 'Refund'], recordPayment: ['تسجيل دفعة', 'Record payment'], amount: ['المبلغ', 'Amount'], reference: ['المرجع', 'Reference'], reason: ['السبب', 'Reason'],
  revenue: ['الإيرادات', 'Revenue'], grossProfit: ['إجمالي الربح', 'Gross profit'], netIncome: ['صافي الربح', 'Net profit'], bookedSales: ['المبيعات المسجلة', 'Booked sales'], collected: ['المحصّل', 'Collected'],
  pendingConfirm: ['بانتظار التأكيد', 'Awaiting confirmation'], toFulfil: ['قيد التجهيز', 'To fulfil'], inDelivery: ['قيد التوصيل', 'In delivery'], lowStock: ['مخزون منخفض', 'Low stock'], expiring: ['قرب الانتهاء', 'Expiring soon'],
  notConnected: ['غير متصل', 'NOT CONNECTED'], notConfigured: ['غير مهيأ', 'NOT CONFIGURED'], timeline: ['السجل', 'Timeline'], items: ['الأصناف', 'Items'], available: ['المتاح', 'Available'], onHand: ['الفعلي', 'On hand'],
  warehouse: ['المستودع', 'Warehouse'], receive: ['استلام', 'Receive'], unitCost: ['التكلفة', 'Unit cost'], transfers: ['التحويلات', 'Transfers'], campaigns: ['الحملات', 'Campaigns'], spend: ['الإنفاق', 'Spend'],
  trial: ['ميزان المراجعة', 'Trial balance'], income: ['قائمة الدخل', 'Income statement'], balance: ['الميزانية', 'Balance sheet'], cashflow: ['التدفق النقدي', 'Cash flow'], ar: ['الذمم المدينة', 'Receivables'], ap: ['الذمم الدائنة', 'Payables'],
  divisions: ['ربحية الأقسام', 'Division profitability'], entries: ['القيود', 'Journal entries'], service: ['خدمة العملاء', 'Customer service'], tasks: ['المهام', 'Tasks'], employees: ['الموظفون', 'Employees'], hr: ['الحضور والرواتب', 'Attendance & payroll'], segments: ['شرائح العملاء', 'Customer segments'], admin: ['المستخدمون والأدوار', 'Users & roles'], notifications: ['الإشعارات', 'Notifications'], post: ['ترحيل (post)', 'Post'], error: ['حدث خطأ', 'Something went wrong'], language: ['English', 'العربية'], from: ['من', 'From'], to: ['إلى', 'To'], all: ['الكل', 'All'],
} as const;
export type Key = keyof typeof D;
export const t = (l: Locale, k: Key) => D[k][l === 'ar' ? 0 : 1];
export const fmt = (n: unknown, l: Locale = 'ar') => new Intl.NumberFormat(l === 'ar' ? 'ar-IQ' : 'en-US', { maximumFractionDigits: 0 }).format(Number(n ?? 0)) + (l === 'ar' ? ' د.ع' : ' IQD');
export const fmtDate = (d: unknown, l: Locale = 'ar') => d ? new Intl.DateTimeFormat(l === 'ar' ? 'ar-IQ' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Baghdad' }).format(new Date(d as string)) : '';
export const STATUS_AR: Record<string, string> = {
  new: 'جديد', awaiting_confirmation: 'بانتظار التأكيد', confirmed: 'مؤكد', preparing: 'قيد التجهيز', ready_for_shipment: 'جاهز للشحن', shipped: 'تم الشحن', delivered: 'تم التسليم', completed: 'مكتمل',
  cancelled: 'ملغي', returned: 'مرتجع', partially_returned: 'مرتجع جزئياً', unpaid: 'غير مدفوع', pending: 'قيد الانتظار', partially_paid: 'مدفوع جزئياً', paid: 'مدفوع', failed: 'فشل', refunded: 'مسترجع', partially_refunded: 'مسترجع جزئياً',
  open: 'مفتوح', in_progress: 'قيد المعالجة', resolved: 'تم الحل', closed: 'مغلق', todo: 'للتنفيذ', doing: 'قيد التنفيذ', done: 'منجز', partially_received: 'مستلم جزئياً', received: 'مستلم', requested: 'مطلوب', approved: 'معتمد', rejected: 'مرفوض', in_transit: 'قيد النقل', succeeded: 'ناجح', processed: 'تمت المعالجة', returned_to_origin: 'عاد للمصدر',
};
export const statusLabel = (s: string, l: Locale) => (l === 'ar' ? STATUS_AR[s] ?? s : s.replace(/_/g, ' '));

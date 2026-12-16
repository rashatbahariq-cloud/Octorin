export const PERMISSIONS: Record<string, string> = {
  'dashboard.view': 'View executive dashboard',
  'catalog.view': 'View products', 'catalog.manage': 'Create / edit products',
  'inventory.view': 'View stock', 'inventory.receive': 'Receive stock', 'inventory.adjust': 'Request stock adjustments',
  'inventory.adjust.approve': 'Approve stock adjustments', 'inventory.transfer': 'Create / run stock transfers',
  'orders.view': 'View orders', 'orders.create': 'Create orders', 'orders.confirm': 'Confirm / progress orders',
  'orders.cancel': 'Cancel orders', 'orders.price_override': 'Override prices', 'orders.ship': 'Ship / deliver orders',
  'payments.view': 'View payments', 'payments.record': 'Record payments / COD collections',
  'payments.refund': 'Issue refunds', 'payments.settle': 'Reconcile settlements',
  'customers.view': 'View customers', 'customers.manage': 'Edit customers',
  'finance.view': 'View financial reports', 'finance.post': 'Post journals / expenses', 'finance.close': 'Close accounting periods',
  'purchasing.view': 'View purchasing', 'purchasing.manage': 'Manage suppliers / POs / receipts',
  'returns.manage': 'Process returns', 'service.manage': 'Customer service cases',
  'marketing.view': 'View marketing', 'marketing.manage': 'Manage campaigns',
  'tasks.manage': 'Manage tasks', 'settings.manage': 'Manage settings', 'users.manage': 'Manage users & roles',
  'audit.view': 'View audit log', 'employees.manage': 'Manage employees & attendance', 'payroll.manage': 'Prepare and post payroll',
};
const ALL = Object.keys(PERMISSIONS);
const pick = (...p: string[]) => p;
export const ROLE_DEFS: Record<string, { ar: string; en: string; allScopes: boolean; perms: string[] }> = {
  owner: { ar: 'المالك', en: 'Owner', allScopes: true, perms: ALL },
  general_manager: { ar: 'المدير العام', en: 'General Manager', allScopes: true, perms: ALL.filter((p) => p !== 'users.manage') },
  division_manager: { ar: 'مدير القسم', en: 'Division Manager', allScopes: false, perms: pick(
    'dashboard.view','catalog.view','catalog.manage','inventory.view','inventory.receive','inventory.adjust','inventory.transfer',
    'orders.view','orders.create','orders.confirm','orders.cancel','orders.ship','payments.view','payments.record',
    'customers.view','customers.manage','returns.manage','service.manage','marketing.view','marketing.manage','tasks.manage','purchasing.view') },
  sales: { ar: 'موظف مبيعات', en: 'Sales Employee', allScopes: false, perms: pick(
    'catalog.view','inventory.view','orders.view','orders.create','orders.confirm','orders.cancel','customers.view','customers.manage','payments.view','tasks.manage') },
  inventory: { ar: 'موظف مخزون', en: 'Inventory Employee', allScopes: false, perms: pick(
    'catalog.view','inventory.view','inventory.receive','inventory.adjust','inventory.transfer','orders.view','orders.confirm','orders.ship','purchasing.view','tasks.manage') },
  customer_service: { ar: 'خدمة العملاء', en: 'Customer Service', allScopes: false, perms: pick(
    'catalog.view','orders.view','orders.create','orders.confirm','customers.view','customers.manage','returns.manage','service.manage','payments.view','tasks.manage') },
  finance: { ar: 'موظف مالي', en: 'Financial Employee', allScopes: true, perms: pick(
    'dashboard.view','orders.view','payments.view','payments.record','payments.refund','payments.settle','finance.view','finance.post',
    'purchasing.view','purchasing.manage','customers.view','marketing.view','inventory.view','catalog.view','payroll.manage') },
};

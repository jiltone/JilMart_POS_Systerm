import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { hashPin, isHashed } from '../lib/pin';
import { DATA_DIR } from '../paths';

// The live database lives outside the code (default: <repo>/database/jilmart.db)
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'jilmart.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

const count = (table: string) => (db.prepare(`SELECT COUNT(*) as c FROM ${table}`).get() as { c: number }).c;

db.exec(`
  CREATE TABLE IF NOT EXISTS cashiers (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    name      TEXT NOT NULL,
    username  TEXT UNIQUE NOT NULL,
    pin       TEXT NOT NULL,
    role      TEXT DEFAULT 'cashier',
    is_active INTEGER DEFAULT 1,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS products (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    barcode            TEXT UNIQUE NOT NULL,
    name               TEXT NOT NULL,
    category           TEXT DEFAULT 'General',
    cost_price         REAL NOT NULL,
    retail_price       REAL NOT NULL,
    stock_quantity     INTEGER NOT NULL DEFAULT 0,
    low_stock_threshold INTEGER DEFAULT 10,
    unit               TEXT DEFAULT 'pcs',
    is_active          INTEGER DEFAULT 1,
    created_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at         TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS quick_keys (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER,
    name       TEXT NOT NULL,
    price      REAL NOT NULL DEFAULT 0,
    color      TEXT DEFAULT '#10B981',
    position   INTEGER DEFAULT 0,
    FOREIGN KEY (product_id) REFERENCES products(id)
  );

  CREATE TABLE IF NOT EXISTS transactions (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    receipt_number   TEXT UNIQUE NOT NULL,
    subtotal         REAL NOT NULL,
    discount_applied REAL DEFAULT 0,
    total_amount     REAL NOT NULL,
    payment_method   TEXT NOT NULL,
    cash_given       REAL DEFAULT 0,
    change_given     REAL DEFAULT 0,
    card_amount      REAL DEFAULT 0,
    mobile_amount    REAL DEFAULT 0,
    cashier_id       INTEGER NOT NULL,
    notes            TEXT DEFAULT '',
    created_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (cashier_id) REFERENCES cashiers(id)
  );

  CREATE TABLE IF NOT EXISTS transaction_items (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    transaction_id  INTEGER NOT NULL,
    product_id      INTEGER NOT NULL,
    quantity        INTEGER NOT NULL,
    price_at_sale   REAL NOT NULL,
    discount_amount REAL DEFAULT 0,
    FOREIGN KEY (transaction_id) REFERENCES transactions(id),
    FOREIGN KEY (product_id)     REFERENCES products(id)
  );

  CREATE TABLE IF NOT EXISTS settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  );
`);

// ── Seed cashiers ─────────────────────────────────────────────────────────────
if (count('cashiers') === 0) {
  const ic = db.prepare('INSERT INTO cashiers (name,username,pin,role) VALUES (?,?,?,?)');
  ic.run('Administrator', 'admin', hashPin('1234'), 'admin');
  ic.run('John Silva',    'john',  hashPin('1111'), 'cashier');
  ic.run('Mary Fernando', 'mary',  hashPin('2222'), 'cashier');
}

// ── Seed products ─────────────────────────────────────────────────────────────
if (count('products') === 0) {
  const ins = db.prepare(`INSERT INTO products
    (barcode,name,category,cost_price,retail_price,stock_quantity,low_stock_threshold,unit)
    VALUES (?,?,?,?,?,?,?,?)`);
  const seed = db.transaction((rows: unknown[][]) => { for (const r of rows) ins.run(...r); });
  seed([
    // Groceries
    ['1001001001','Samba Rice 5kg',      'Groceries', 650,  780,  50, 10, 'bag'],
    ['1001001002','White Rice 5kg',      'Groceries', 600,  720,  45, 10, 'bag'],
    ['1001001003','Coconut Oil 1L',      'Groceries', 380,  450,  30,  5, 'bottle'],
    ['1001001004','Dhal Red 1kg',        'Groceries', 280,  340,  40,  8, 'pack'],
    ['1001001005','Sugar 1kg',           'Groceries', 180,  220,  60, 15, 'pack'],
    ['1001001006','Salt 400g',           'Groceries',  60,   80,  80, 20, 'pack'],
    ['1001001007','Wheat Flour 1kg',     'Groceries', 140,  180,  35, 10, 'pack'],
    ['1001001008','Coconut Milk 400ml',  'Groceries', 120,  155,  25,  5, 'can'],
    // Beverages
    ['2001001001','Elephant Tea 100g',   'Beverages', 320,  390,  25,  5, 'pack'],
    ['2001001002','Nescafe 200g',        'Beverages', 850,  990,  20,  5, 'jar'],
    ['2001001003','Milo 400g',           'Beverages', 680,  820,  22,  5, 'tin'],
    ['2001001004','Coca-Cola 330ml',     'Beverages',  85,  110, 100, 20, 'can'],
    ['2001001005','Sprite 330ml',        'Beverages',  85,  110,  80, 20, 'can'],
    ['2001001006','Water 1.5L',          'Beverages',  55,   75, 120, 30, 'bottle'],
    ['2001001007','Orange Juice 1L',     'Beverages', 280,  340,  18,  5, 'pack'],
    // Dairy
    ['3001001001','Highland Milk 1L',    'Dairy',     280,  340,  30, 10, 'pack'],
    ['3001001002','Curd 400ml',          'Dairy',     180,  220,  20,  5, 'cup'],
    ['3001001003','Butter 200g',         'Dairy',     350,  420,  15,  5, 'pack'],
    ['3001001004','Cheese Slice 200g',   'Dairy',     380,  460,  12,  5, 'pack'],
    ['3001001005','Yogurt 150g',         'Dairy',     110,  140,  24,  8, 'cup'],
    // Bakery
    ['4001001001','White Bread',         'Bakery',     75,   95,  40, 10, 'loaf'],
    ['4001001002','Brown Bread',         'Bakery',     90,  115,  25,  8, 'loaf'],
    ['4001001003','Cream Crackers 200g', 'Bakery',    120,  155,  30,  8, 'pack'],
    ['4001001004','Biscuits 100g',       'Bakery',     60,   80,  50, 10, 'pack'],
    // Household
    ['5001001001','Sunlight Soap 130g',  'Household',  85,  110,  50, 10, 'bar'],
    ['5001001002','Rinso 1kg',           'Household', 320,  390,  25,  8, 'pack'],
    ['5001001003','Toilet Paper 4-Roll', 'Household', 180,  220,  35, 10, 'pack'],
    ['5001001004','Washing Powder 1kg',  'Household', 290,  360,  20,  5, 'pack'],
    // Personal Care
    ['6001001001','Head & Shoulders 180ml','Personal Care',320,390,15,5,'bottle'],
    ['6001001002','Colgate 100ml',       'Personal Care',110,140,30,8,'tube'],
    ['6001001003','Lifebuoy Soap 100g',  'Personal Care', 65, 90,40,10,'bar'],
    // Produce
    ['7001001001','Carrot 1kg',          'Produce',   120,  160,  20,  5, 'kg'],
    ['7001001002','Tomato 1kg',          'Produce',   140,  180,  18,  5, 'kg'],
    ['7001001003','Potato 1kg',          'Produce',   100,  135,  25,  5, 'kg'],
    ['7001001004','Onion 1kg',           'Produce',    90,  120,  30,  5, 'kg'],
    ['7001001005','Cabbage (each)',       'Produce',    95,  130,  15,  5, 'pcs'],
    // Snacks
    ['8001001001','Chips 50g',           'Snacks',     55,   75,  60, 10, 'pack'],
    ['8001001002','Chocolate 50g',       'Snacks',    110,  145,  40, 10, 'bar'],
    ['8001001003','Peanuts 100g',        'Snacks',     70,   95,  35,  8, 'pack'],
    // Bags
    ['9001001001','Carry Bag Small',     'Bags',        3,    5, 500, 50, 'pcs'],
    ['9001001002','Carry Bag Large',     'Bags',        5,    8, 300, 50, 'pcs'],
  ]);
}

// ── Seed quick keys ───────────────────────────────────────────────────────────
if (count('quick_keys') === 0) {
  const pid = (b: string): number | null => (db.prepare('SELECT id FROM products WHERE barcode=?').get(b) as { id: number } | undefined)?.id ?? null;
  const ik = db.prepare('INSERT INTO quick_keys (product_id,name,price,color,position) VALUES (?,?,?,?,?)');
  const sq = db.transaction(() => {
    ik.run(pid('9001001001'), 'Small Bag',   5,   '#10B981', 1);
    ik.run(pid('9001001002'), 'Large Bag',   8,   '#059669', 2);
    ik.run(pid('7001001001'), 'Carrot /kg',  160, '#F59E0B', 3);
    ik.run(pid('7001001002'), 'Tomato /kg',  180, '#EF4444', 4);
    ik.run(pid('7001001003'), 'Potato /kg',  135, '#8B5CF6', 5);
    ik.run(pid('7001001004'), 'Onion /kg',   120, '#EC4899', 6);
    ik.run(null,              'Misc Item',   0,   '#6B7280', 7);
    ik.run(null,              'Custom',      0,   '#374151', 8);
  });
  sq();
}

// ── Seed settings ─────────────────────────────────────────────────────────────
if (count('settings') === 0) {
  const is = db.prepare('INSERT INTO settings (key,value) VALUES (?,?)');
  const ss = db.transaction(() => {
    is.run('store_name',    'JilMart Supermarket');
    is.run('store_address', '123 Main Street, Colombo 03');
    is.run('store_phone',   '+94 11 234 5678');
    is.run('store_email',   'info@jilmart.lk');
    is.run('currency',      'LKR');
    is.run('tax_rate',      '0');
    is.run('receipt_footer','Thank you for shopping at JilMart!\nPlease come again.');
    is.run('low_stock_alert','1');
    is.run('printer_width', '48');
  });
  ss();
}

// ── Migrations (PRAGMA user_version) ──────────────────────────────────────────
const migrations: Array<() => void> = [
  // v1 — Phase 1: shifts, returns/voids, audit log, server sessions, safe sales
  () => {
    db.exec(`
      ALTER TABLE transactions ADD COLUMN status          TEXT DEFAULT 'COMPLETED';
      ALTER TABLE transactions ADD COLUMN shift_id        INTEGER;
      ALTER TABLE transactions ADD COLUMN client_ref      TEXT;
      ALTER TABLE transactions ADD COLUMN tax_amount      REAL DEFAULT 0;
      ALTER TABLE transactions ADD COLUMN refunded_amount REAL DEFAULT 0;
      ALTER TABLE transactions ADD COLUMN void_reason     TEXT;
      ALTER TABLE transactions ADD COLUMN voided_by       INTEGER;
      ALTER TABLE transactions ADD COLUMN voided_at       TIMESTAMP;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_txn_client_ref ON transactions(client_ref);
      CREATE INDEX IF NOT EXISTS idx_txn_created ON transactions(created_at);
      CREATE INDEX IF NOT EXISTS idx_txn_shift   ON transactions(shift_id);

      ALTER TABLE transaction_items ADD COLUMN description  TEXT;
      ALTER TABLE transaction_items ADD COLUMN refunded_qty INTEGER DEFAULT 0;
      CREATE INDEX IF NOT EXISTS idx_ti_txn ON transaction_items(transaction_id);

      ALTER TABLE products ADD COLUMN track_stock INTEGER DEFAULT 1;

      CREATE TABLE IF NOT EXISTS sessions (
        token      TEXT PRIMARY KEY,
        cashier_id INTEGER NOT NULL,
        expires_at TIMESTAMP NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (cashier_id) REFERENCES cashiers(id)
      );

      CREATE TABLE IF NOT EXISTS shifts (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        cashier_id      INTEGER NOT NULL,
        status          TEXT NOT NULL DEFAULT 'OPEN',
        opening_float   REAL NOT NULL DEFAULT 0,
        expected_cash   REAL,
        counted_cash    REAL,
        variance        REAL,
        summary         TEXT,
        notes           TEXT DEFAULT '',
        opened_at       TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        closed_at       TIMESTAMP,
        FOREIGN KEY (cashier_id) REFERENCES cashiers(id)
      );
      CREATE INDEX IF NOT EXISTS idx_shift_cashier ON shifts(cashier_id, status);

      CREATE TABLE IF NOT EXISTS refunds (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        refund_number  TEXT UNIQUE NOT NULL,
        transaction_id INTEGER NOT NULL,
        amount         REAL NOT NULL,
        method         TEXT NOT NULL DEFAULT 'CASH',
        reason         TEXT NOT NULL,
        cashier_id     INTEGER NOT NULL,
        approved_by    INTEGER,
        shift_id       INTEGER,
        created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (transaction_id) REFERENCES transactions(id)
      );

      CREATE TABLE IF NOT EXISTS refund_items (
        id                  INTEGER PRIMARY KEY AUTOINCREMENT,
        refund_id           INTEGER NOT NULL,
        transaction_item_id INTEGER NOT NULL,
        product_id          INTEGER NOT NULL,
        quantity            INTEGER NOT NULL,
        amount              REAL NOT NULL,
        restock             INTEGER DEFAULT 1,
        FOREIGN KEY (refund_id) REFERENCES refunds(id)
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        cashier_id  INTEGER,
        action      TEXT NOT NULL,
        entity      TEXT,
        entity_id   INTEGER,
        details     TEXT,
        ip          TEXT,
        created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at);
    `);

    // Hidden product used to record custom-priced "Misc" items on receipts
    db.prepare(`INSERT OR IGNORE INTO products
      (barcode,name,category,cost_price,retail_price,stock_quantity,low_stock_threshold,unit,is_active,track_stock)
      VALUES ('MISC','Miscellaneous Item','General',0,0,0,0,'pcs',0,0)`).run();

    const is = db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)');
    is.run('vat_number', '');
    is.run('max_cashier_discount', '10');
    is.run('allow_negative_stock', '0');
    is.run('require_shift', '1');
  },

  // v2 — Phase 2: offline sales, till names, network printers, customer display
  () => {
    db.exec(`
      ALTER TABLE transactions ADD COLUMN is_offline      INTEGER DEFAULT 0;
      ALTER TABLE transactions ADD COLUMN offline_receipt TEXT;
      ALTER TABLE transactions ADD COLUMN till            TEXT;
      CREATE INDEX IF NOT EXISTS idx_txn_offline_receipt ON transactions(offline_receipt);
    `);
    const is = db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)');
    is.run('printers', '[]');
    is.run('display_message', 'Welcome to JilMart!');
  },

  // v3 — Phase 3: weighed items, packs, promotions, customers & loyalty,
  //               suppliers & purchase orders, batches & expiry
  () => {
    db.exec(`
      ALTER TABLE products ADD COLUMN is_weighed  INTEGER DEFAULT 0;
      ALTER TABLE products ADD COLUMN plu         TEXT;
      ALTER TABLE products ADD COLUMN supplier_id INTEGER;
      CREATE INDEX IF NOT EXISTS idx_products_plu ON products(plu);

      CREATE TABLE IF NOT EXISTS product_packs (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        product_id INTEGER NOT NULL,
        barcode    TEXT UNIQUE NOT NULL,
        name       TEXT NOT NULL,
        qty        INTEGER NOT NULL,
        price      REAL,
        FOREIGN KEY (product_id) REFERENCES products(id)
      );

      ALTER TABLE transaction_items ADD COLUMN pack_id        INTEGER;
      ALTER TABLE transaction_items ADD COLUMN units_per      REAL DEFAULT 1;
      ALTER TABLE transaction_items ADD COLUMN promo_discount REAL DEFAULT 0;
      ALTER TABLE transaction_items ADD COLUMN promo_name     TEXT;

      CREATE TABLE IF NOT EXISTS customers (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        name        TEXT NOT NULL,
        phone       TEXT UNIQUE NOT NULL,
        email       TEXT DEFAULT '',
        points      INTEGER NOT NULL DEFAULT 0,
        total_spent REAL NOT NULL DEFAULT 0,
        visits      INTEGER NOT NULL DEFAULT 0,
        last_visit  TIMESTAMP,
        notes       TEXT DEFAULT '',
        is_active   INTEGER DEFAULT 1,
        created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      ALTER TABLE transactions ADD COLUMN customer_id     INTEGER;
      ALTER TABLE transactions ADD COLUMN points_earned   INTEGER DEFAULT 0;
      ALTER TABLE transactions ADD COLUMN points_redeemed INTEGER DEFAULT 0;
      ALTER TABLE transactions ADD COLUMN points_value    REAL DEFAULT 0;
      ALTER TABLE transactions ADD COLUMN promo_savings   REAL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS idx_txn_customer ON transactions(customer_id);

      CREATE TABLE IF NOT EXISTS promotions (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        type       TEXT NOT NULL,          -- percent | special_price | multibuy | bundle
        scope      TEXT NOT NULL DEFAULT 'products',  -- products | category | all
        product_ids TEXT DEFAULT '[]',
        category   TEXT,
        percent    REAL,
        price      REAL,
        buy_qty    INTEGER,
        get_qty    INTEGER,
        bundle_qty INTEGER,
        starts_on  TEXT,
        ends_on    TEXT,
        days       TEXT,                   -- weekdays it runs, e.g. "06" = Sun+Sat
        time_from  TEXT,
        time_to    TEXT,
        priority   INTEGER DEFAULT 0,
        is_active  INTEGER DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS suppliers (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        name       TEXT NOT NULL,
        contact    TEXT DEFAULT '',
        phone      TEXT DEFAULT '',
        email      TEXT DEFAULT '',
        address    TEXT DEFAULT '',
        notes      TEXT DEFAULT '',
        is_active  INTEGER DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS purchase_orders (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        po_number   TEXT UNIQUE NOT NULL,
        supplier_id INTEGER NOT NULL,
        status      TEXT NOT NULL DEFAULT 'DRAFT',  -- DRAFT | ORDERED | PARTIAL | RECEIVED | CANCELLED
        notes       TEXT DEFAULT '',
        created_by  INTEGER,
        created_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        ordered_at  TIMESTAMP,
        received_at TIMESTAMP,
        FOREIGN KEY (supplier_id) REFERENCES suppliers(id)
      );

      CREATE TABLE IF NOT EXISTS po_items (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        po_id        INTEGER NOT NULL,
        product_id   INTEGER NOT NULL,
        qty_ordered  REAL NOT NULL,
        qty_received REAL NOT NULL DEFAULT 0,
        unit_cost    REAL NOT NULL DEFAULT 0,
        FOREIGN KEY (po_id) REFERENCES purchase_orders(id),
        FOREIGN KEY (product_id) REFERENCES products(id)
      );

      CREATE TABLE IF NOT EXISTS product_batches (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        product_id    INTEGER NOT NULL,
        batch_no      TEXT DEFAULT '',
        expiry_date   TEXT,
        qty_received  REAL NOT NULL,
        qty_remaining REAL NOT NULL,
        unit_cost     REAL,
        po_id         INTEGER,
        received_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (product_id) REFERENCES products(id)
      );
      CREATE INDEX IF NOT EXISTS idx_batches_product ON product_batches(product_id, expiry_date);
    `);

    // Produce sold loose by the kg
    db.prepare("UPDATE products SET is_weighed=1 WHERE unit='kg'").run();

    const is = db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)');
    is.run('loyalty_enabled', '1');
    is.run('loyalty_points_per_100', '1');   // points earned per LKR 100 spent
    is.run('loyalty_point_value', '1');      // LKR one point is worth
    is.run('loyalty_min_redeem', '100');     // fewest points that can be used
    is.run('scale_prefix', '20');            // scale labels: 20 PPPPP WWWWW C
    is.run('scale_plu_digits', '5');
    is.run('scale_value', 'weight');         // weight (grams) | price
    is.run('scale_price_decimals', '0');     // price labels in whole rupees
    is.run('expiry_warning_days', '30');
  },

  // v4 — Phase 4: e-receipts & SMS, payment references, supplier lead times
  () => {
    db.exec(`
      ALTER TABLE transactions ADD COLUMN receipt_token TEXT;
      ALTER TABLE transactions ADD COLUMN payment_ref   TEXT;
      ALTER TABLE transactions ADD COLUMN card_last4    TEXT;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_txn_receipt_token ON transactions(receipt_token);

      ALTER TABLE suppliers ADD COLUMN lead_time_days INTEGER DEFAULT 3;

      CREATE TABLE IF NOT EXISTS message_log (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        channel        TEXT NOT NULL,          -- sms
        kind           TEXT NOT NULL,          -- receipt | summary | test
        to_number      TEXT NOT NULL,
        message        TEXT NOT NULL,
        status         TEXT NOT NULL,          -- sent | failed
        response       TEXT,
        transaction_id INTEGER,
        cashier_id     INTEGER,
        created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    const is = db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)');
    is.run('sms_provider', 'none');          // none | notifylk | http
    is.run('notify_user_id', '');
    is.run('notify_api_key', '');
    is.run('notify_sender_id', 'NotifyDEMO');
    is.run('sms_http_url', '');              // e.g. https://gw/send?to={to}&msg={message}
    is.run('sms_auto_receipt', '0');
    is.run('public_url', '');                // address customers/owner reach the POS at
    is.run('owner_phone', '');
    is.run('daily_summary_time', '');        // HH:MM, empty = off
    is.run('daily_summary_last', '');
    is.run('lankaqr_payload', '');
    is.run('ai_enabled', '0');
    is.run('forecast_days', '56');
    is.run('reorder_cover_days', '14');
  },

  // v5 — Customer credit accounts ("the book"): buy now, pay later
  () => {
    db.exec(`
      ALTER TABLE customers ADD COLUMN credit_limit   REAL NOT NULL DEFAULT 0;   -- 0 = may not buy on credit
      ALTER TABLE customers ADD COLUMN credit_balance REAL NOT NULL DEFAULT 0;   -- what they owe the shop
      ALTER TABLE customers ADD COLUMN credit_days    INTEGER NOT NULL DEFAULT 30; -- pay within, else overdue
      ALTER TABLE transactions ADD COLUMN credit_amount REAL DEFAULT 0;           -- part of the bill put on account

      -- Every change to a balance, so the statement always adds up
      CREATE TABLE IF NOT EXISTS credit_ledger (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id    INTEGER NOT NULL REFERENCES customers(id),
        kind           TEXT NOT NULL,            -- SALE | PAYMENT | REFUND | VOID | ADJUST
        amount         REAL NOT NULL,            -- + adds to what they owe, − takes off
        balance_after  REAL NOT NULL,
        method         TEXT,                     -- payments: CASH | CARD | MOBILE
        reference      TEXT,
        note           TEXT,
        transaction_id INTEGER,
        refund_id      INTEGER,
        cashier_id     INTEGER,
        shift_id       INTEGER,
        created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_credit_ledger_customer ON credit_ledger(customer_id, id);
      CREATE INDEX IF NOT EXISTS idx_credit_ledger_shift    ON credit_ledger(shift_id);
    `);
  },

  // v6 — Wholesale prices, shelf labels, returns to suppliers, gift vouchers
  () => {
    db.exec(`
      ALTER TABLE products ADD COLUMN price_tiers      TEXT;       -- JSON [{min_qty, price}]
      ALTER TABLE products ADD COLUMN price_changed_at TIMESTAMP;  -- for "print labels for changed prices"
      UPDATE products SET price_changed_at = COALESCE(updated_at, created_at);
      ALTER TABLE transaction_items ADD COLUMN list_price REAL;    -- normal price, when a wholesale price was used
      ALTER TABLE transactions ADD COLUMN voucher_amount REAL DEFAULT 0;
      ALTER TABLE transactions ADD COLUMN voucher_id     INTEGER;

      CREATE TABLE IF NOT EXISTS supplier_returns (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        return_number TEXT UNIQUE NOT NULL,
        supplier_id   INTEGER NOT NULL REFERENCES suppliers(id),
        status        TEXT NOT NULL DEFAULT 'CREDIT_DUE',  -- CREDIT_DUE | CREDITED
        total         REAL NOT NULL DEFAULT 0,             -- at cost: what the supplier owes back
        notes         TEXT,
        credit_note   TEXT,                                -- supplier's credit note / how it was settled
        cashier_id    INTEGER,
        credited_by   INTEGER,
        credited_at   TIMESTAMP,
        created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS supplier_return_items (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        return_id  INTEGER NOT NULL REFERENCES supplier_returns(id),
        product_id INTEGER NOT NULL REFERENCES products(id),
        batch_id   INTEGER,
        qty        REAL NOT NULL,
        unit_cost  REAL NOT NULL DEFAULT 0,
        reason     TEXT
      );

      CREATE TABLE IF NOT EXISTS gift_vouchers (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        code          TEXT UNIQUE NOT NULL,              -- 13 digits starting 29 (prints as a barcode)
        initial_value REAL NOT NULL,
        balance       REAL NOT NULL,
        status        TEXT NOT NULL DEFAULT 'ACTIVE',    -- ACTIVE | CANCELLED
        expires_on    DATE,
        issued_to     TEXT,
        note          TEXT,
        issue_method  TEXT,                              -- CASH | CARD | MOBILE | FREE
        cashier_id    INTEGER,
        shift_id      INTEGER,
        created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS voucher_ledger (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        voucher_id     INTEGER NOT NULL REFERENCES gift_vouchers(id),
        kind           TEXT NOT NULL,                    -- ISSUE | REDEEM | VOID | CANCEL
        amount         REAL NOT NULL,                    -- + adds to the balance, − takes off
        balance_after  REAL NOT NULL,
        method         TEXT,
        transaction_id INTEGER,
        cashier_id     INTEGER,
        shift_id       INTEGER,
        note           TEXT,
        created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_voucher_ledger_shift ON voucher_ledger(shift_id);
    `);
    const is = db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)');
    is.run('voucher_valid_days', '365');
    is.run('label_layout', '3x8');           // shelf labels per A4 sheet: 3x8 | 2x5 | 4x10
  },

  // v7 — Staff attendance (an option: off until a shop turns it on)
  () => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS attendance (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        cashier_id INTEGER NOT NULL REFERENCES cashiers(id),
        clock_in   TIMESTAMP NOT NULL,                -- UTC, like every other time here
        clock_out  TIMESTAMP,                         -- NULL = still clocked in (or forgot)
        source     TEXT NOT NULL DEFAULT 'PIN',       -- PIN | MANUAL (added by a supervisor)
        note       TEXT,
        edited_by  INTEGER,
        edited_at  TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_attendance_person ON attendance(cashier_id, clock_in);
      CREATE INDEX IF NOT EXISTS idx_attendance_in ON attendance(clock_in);
    `);
    const is = db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)');
    is.run('attendance_enabled', '0');
    is.run('attendance_max_hours', '14');    // open longer than this = "forgot to clock out"
  },

  // v8 — IRD tax invoices (VAT-exempt items, TIN, serial numbers) and PDPA
  // (customer consent, SMS opt-out, erasing personal data)
  () => {
    db.exec(`
      ALTER TABLE products          ADD COLUMN vat_exempt INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE transaction_items ADD COLUMN vat_exempt INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE transactions      ADD COLUMN tax_rate REAL;          -- VAT % when sold (NULL = older sale)
      ALTER TABLE transactions      ADD COLUMN taxable_amount REAL;    -- part of the total that carries VAT

      ALTER TABLE customers ADD COLUMN consent_at   TIMESTAMP;            -- agreed we keep their details
      ALTER TABLE customers ADD COLUMN consent_by   INTEGER;
      ALTER TABLE customers ADD COLUMN marketing_ok INTEGER NOT NULL DEFAULT 0;   -- offers by SMS
      ALTER TABLE customers ADD COLUMN sms_opt_out  INTEGER NOT NULL DEFAULT 0;   -- no SMS at all
      ALTER TABLE customers ADD COLUMN erased_at    TIMESTAMP;            -- personal data removed

      CREATE TABLE IF NOT EXISTS tax_invoices (
        id             INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_number TEXT UNIQUE NOT NULL,       -- YYMMM_QQQQ_XXXXX (IRD Gazette 2481/22)
        seq            INTEGER NOT NULL,           -- the XXXXX part; continues month to month
        transaction_id INTEGER UNIQUE NOT NULL REFERENCES transactions(id),
        buyer_name     TEXT NOT NULL,
        buyer_address  TEXT NOT NULL,
        buyer_tin      TEXT,
        rate           REAL NOT NULL,
        value_excl     REAL NOT NULL,
        vat            REAL NOT NULL,
        total_incl     REAL NOT NULL,
        cashier_id     INTEGER,
        issued_at      TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);
    const is = db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)');
    is.run('tin', '');                          // the shop's 9-digit Taxpayer Identification Number
    is.run('invoice_branch_code', 'MAIN');      // the QQQQ part of the tax invoice number
    is.run('sms_optout_line', '1');             // add "Stop SMS? …" to automatic messages
    is.run('privacy_notice', 'We keep your name and phone number to send receipts and give loyalty points. '
      + 'We do not share them. Ask us any time to see, change or delete them.');
  },
];

const current = db.pragma('user_version', { simple: true }) as number;
for (let v = current; v < migrations.length; v++) {
  db.transaction(() => {
    migrations[v]();
    db.pragma(`user_version = ${v + 1}`);
  })();
  console.log(`  🔧 Database migrated to v${v + 1}`);
}

// Settings added after a migration first ran are filled in on every start
{
  const is = db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)');
  is.run('scale_price_decimals', '0');
}

// Hash any PIN still stored in plain text (from older versions)
{
  const plain = (db.prepare('SELECT id,pin FROM cashiers').all() as { id: number; pin: string }[]).filter(c => !isHashed(c.pin));
  const up = db.prepare('UPDATE cashiers SET pin=? WHERE id=?');
  db.transaction(() => plain.forEach(c => up.run(hashPin(c.pin), c.id)))();
  if (plain.length) console.log(`  🔐 Secured ${plain.length} plain-text PIN(s)`);
}

// Drop expired login sessions
db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now')").run();

export = db;

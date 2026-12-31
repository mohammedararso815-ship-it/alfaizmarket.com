require('dotenv').config({ path: require('path').resolve(__dirname, '..', '.env') });
require('dotenv').config({ path: require('path').resolve(__dirname, '.env'), override: true });

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const Stripe = require('stripe');
const Database = require('better-sqlite3');

const app = express();
const PORT = Number(process.env.PORT || 5000);
const JWT_SECRET = process.env.JWT_SECRET || 'alfaiz-dev-secret-change-in-prod';
const PUBLIC_BASE_URL = (process.env.APP_URL || process.env.PUBLIC_BASE_URL || process.env.BASE_URL || process.env.SITE_URL || `http://localhost:${PORT}`).replace(/\/+$/, '');
const STRIPE_SECRET_KEY = process.env.STRIPE_SECRET_KEY || '';
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || '';
const serverEnvPath = path.resolve(__dirname, '.env');
const rootEnvPath = path.resolve(__dirname, '..', '.env');
let ADMIN_PASSKEY = process.env.ADMIN_PASSKEY || 'ALFAIZ-ADMIN-2026';

const stripe = STRIPE_SECRET_KEY ? new Stripe(STRIPE_SECRET_KEY) : null;

function getBaseUrl(req) {
  const configured = (
    process.env.APP_URL ||
    process.env.PUBLIC_BASE_URL ||
    process.env.BASE_URL ||
    process.env.SITE_URL ||
    ''
  ).trim();

  if (configured) {
    return configured.replace(/\/+$/, '');
  }

  const forwardedProto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim();
  const host = String(req?.get?.('host') || `localhost:${PORT}`).trim();
  const isLocal = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host);
  const proto = isLocal ? (req?.protocol || 'http') : (forwardedProto || 'https');
  return `${proto}://${host}`.replace(/\/+$/, '');
}

function toHttpsImageUrl(imageUrl, baseUrl) {
  if (!imageUrl || typeof imageUrl !== 'string') return undefined;
  const trimmed = imageUrl.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('https://')) return trimmed;
  if (trimmed.startsWith('http://')) {
    return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(trimmed)
      ? trimmed
      : trimmed.replace(/^http:\/\//i, 'https://');
  }
  if (trimmed.startsWith('/')) {
    const full = `${baseUrl}${trimmed}`;
    return full.startsWith('https://') || /^http:\/\/(localhost|127\.0\.0\.1)/i.test(full)
      ? full
      : undefined;
  }
  return undefined;
}

// Resolve DATA_DIR for Render / persistent disks (fallback to local server/root)
const configuredDataDir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : '';
const rootDbPath = path.resolve(__dirname, '..', 'alfaiz_marketplace.db');
const serverDbPath = path.resolve(__dirname, 'alfaiz_marketplace.db');

let dataDir = configuredDataDir;
if (!dataDir) {
  if (fs.existsSync(rootDbPath)) dataDir = path.resolve(__dirname, '..');
  else if (fs.existsSync(serverDbPath)) dataDir = __dirname;
  else dataDir = __dirname;
}
fs.mkdirSync(dataDir, { recursive: true });

const dbPath = path.join(dataDir, 'alfaiz_marketplace.db');
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

const uploadsDir = path.join(dataDir, 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });

// Resolve client directory whether copied into server/client or kept at ../client
const serverClientDir = path.resolve(__dirname, 'client');
const rootClientDir = path.resolve(__dirname, '..', 'client');
const publicDir = path.resolve(__dirname, '..', 'public');
const clientDir = fs.existsSync(path.join(serverClientDir, 'index.html'))
  ? serverClientDir
  : (fs.existsSync(path.join(rootClientDir, 'index.html')) ? rootClientDir : serverClientDir);

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    phone TEXT NOT NULL DEFAULT 'N/A',
    password_hash TEXT NOT NULL,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    badge TEXT,
    category TEXT,
    stock INTEGER DEFAULT 0,
    reorder_point INTEGER DEFAULT 10,
    vendor_name TEXT DEFAULT 'ALFAIZ Istanbul Export Hub',
    price_usd REAL NOT NULL,
    description TEXT,
    image_url TEXT,
    variants_json TEXT DEFAULT '[]',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_code TEXT UNIQUE NOT NULL,
    user_id INTEGER,
    customer_name TEXT,
    customer_email TEXT,
    customer_phone TEXT,
    shipping_city TEXT,
    currency TEXT DEFAULT 'USD',
    subtotal_amount REAL DEFAULT 0,
    discount_amount REAL DEFAULT 0,
    total_amount REAL NOT NULL,
    amount_paid REAL DEFAULT 0,
    payment_method TEXT DEFAULT 'stripe',
    payment_provider TEXT,
    payment_ref TEXT,
    payment_status TEXT DEFAULT 'PENDING',
    status TEXT DEFAULT 'Pending Payment',
    exception_flag TEXT DEFAULT '',
    exception_note TEXT DEFAULT '',
    vendor_name TEXT DEFAULT 'ALFAIZ Istanbul Export Hub',
    stripe_session_id TEXT,
    carrier TEXT DEFAULT 'ALFAIZ Express Logistics',
    tracking_number TEXT,
    estimated_delivery TEXT DEFAULT '3-7 Business Days',
    tracking_history TEXT DEFAULT '[]',
    items_json TEXT DEFAULT '[]',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS webhook_events (
    event_id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    processed_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS sourcing_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    product_name TEXT NOT NULL,
    quantity INTEGER DEFAULT 1,
    target_budget TEXT,
    delivery_destination TEXT NOT NULL,
    shipping_speed TEXT,
    notes TEXT,
    media_files TEXT DEFAULT '[]',
    quoted_amount REAL,
    quoted_currency TEXT DEFAULT 'USD',
    quoted_eta TEXT,
    quote_status TEXT DEFAULT 'PENDING_REVIEW',
    order_id INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS support_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_code TEXT,
    channel TEXT,
    department TEXT,
    sender_name TEXT,
    sender_contact TEXT,
    subject TEXT,
    message TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS journal_entries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entry_date TEXT NOT NULL DEFAULT (date('now')),
    description TEXT NOT NULL,
    account_name TEXT NOT NULL,
    entry_type TEXT NOT NULL CHECK (entry_type IN ('DEBIT', 'CREDIT')),
    amount REAL NOT NULL,
    currency TEXT NOT NULL DEFAULT 'USD',
    reference_order_id INTEGER,
    is_closing INTEGER DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

function ensureColumn(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function ensureOrderTrackingColumns() {
  ensureColumn('orders', 'shipping_city', 'TEXT');
  ensureColumn('orders', 'subtotal_amount', 'REAL DEFAULT 0');
  ensureColumn('orders', 'discount_amount', 'REAL DEFAULT 0');
  ensureColumn('orders', 'amount_paid', 'REAL DEFAULT 0');
  ensureColumn('orders', 'payment_method', "TEXT DEFAULT 'stripe'");
  ensureColumn('orders', 'exception_flag', "TEXT DEFAULT ''");
  ensureColumn('orders', 'exception_note', "TEXT DEFAULT ''");
  ensureColumn('orders', 'vendor_name', "TEXT DEFAULT 'ALFAIZ Istanbul Export Hub'");
  ensureColumn('orders', 'carrier', "TEXT DEFAULT 'ALFAIZ Express Logistics'");
  ensureColumn('orders', 'tracking_number', 'TEXT');
  ensureColumn('orders', 'estimated_delivery', "TEXT DEFAULT '3-7 Business Days'");
  ensureColumn('orders', 'tracking_history', "TEXT DEFAULT '[]'");
  ensureColumn('orders', 'items_json', "TEXT DEFAULT '[]'");
  ensureColumn('orders', 'stripe_session_id', 'TEXT');

  ensureColumn('products', 'reorder_point', 'INTEGER DEFAULT 10');
  ensureColumn('products', 'vendor_name', "TEXT DEFAULT 'ALFAIZ Istanbul Export Hub'");
  ensureColumn('products', 'variants_json', "TEXT DEFAULT '[]'");

  ensureColumn('sourcing_requests', 'quoted_amount', 'REAL');
  ensureColumn('sourcing_requests', 'quoted_currency', "TEXT DEFAULT 'USD'");
  ensureColumn('sourcing_requests', 'quoted_eta', 'TEXT');
  ensureColumn('sourcing_requests', 'quote_status', "TEXT DEFAULT 'PENDING_REVIEW'");
  ensureColumn('sourcing_requests', 'order_id', 'INTEGER');

  ensureColumn('journal_entries', 'is_closing', 'INTEGER DEFAULT 0');
}
ensureOrderTrackingColumns();

// YAMA Socks Constants
const YAMA_WARM_CREAM_IMG = 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTpmZjEwMGQzN2Y1Zjg3YmFiOjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjMzOTEwMTA5MjhmEAIYASIKaW1hZ2UvanBlZw==';
const YAMA_WARM_CREAM_DESC = 'Clean, minimalist, and effortlessly comfortable, the YAMA Classic Ribbed Crew Socks in Warm Cream add a refined touch to any outfit. Designed with a soft-touch ribbed knit that hugs the calf without pinching, finished with the embroidered YAMA emblem patch on the cuff.';

const YAMA_BLACK_IMG = 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTo0ZjllMjY4NzVkZjI0M2NkOjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjMzOTEwMTIyNDVmEAIYASIKaW1hZ2UvanBlZw==';
const YAMA_BLACK_DESC = 'Elevate your daily essentials with the YAMA Classic Ribbed Crew Socks in Onyx Black. Made from a soft, breathable combed cotton blend, these mid-calf socks feature a structured ribbed leg for a stay-up fit and the signature woven YAMA crest patch at the cuff.';

const YAMA_COLORBLOCK_IMG = 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MToxYTI0MjMzOTI4NjMzMTU5OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjMzOTEwMGZmYTRmEAIYASIKaW1hZ2UvanBlZw==';
const YAMA_COLORBLOCK_DESC = 'Add subtle contrast to your rotation with the YAMA Two-Tone Colorblock Crew Socks.';

const YAMA_FOREST_IMG = 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTo3NThkOTg2NTgyZjU5ODJkOjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjMzOTEwMTJiYjlmEAIYASIKaW1hZ2UvanBlZw==';
const YAMA_FOREST_DESC = 'Rich and versatile, the YAMA Classic Ribbed Crew Socks in Forest Green.';

const YAMA_GREY_IMG = 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTo3NWNmY2E2ZjAzOGZlNTc1OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjMzOTEwMTAxYmZmEAIYASIKaW1hZ2UvanBlZw==';
const YAMA_GREY_DESC = 'Soft, durable, and easy to match, the YAMA Everyday Low-Cut Ankle Socks in Heather Grey.';

// Cozy Cloud Plush Slipper Socks Constants
const COZY_CLOUD_TITLE = 'Cozy Cloud Over-the-Knee Plush Slipper Socks – Heather Grey';
const COZY_CLOUD_GREY_IMG = 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTo5YmRjZGQ4ZTRhYzY4NDJkOjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjM1MGYwZjAwNTlmEAIYASIKaW1hZ2UvanBlZw==';
const COZY_CLOUD_GREY_DESC = 'Wrap your legs in ultra-soft warmth with our Cozy Cloud Over-the-Knee Plush Slipper Socks in Heather Grey. Crafted from thick, breathable sherpa fleece with adorable plush pom-pom details at the cuff, these socks keep you warm from toe to thigh during chilly mornings and cozy nights in.';

const COZY_CLOUD_VARIANTS = [
  {
    label: 'Butter Yellow',
    sku: 'PLUSH-OTK-CRM',
    title: 'Cozy Cloud Over-the-Knee Plush Slipper Socks- Butter Yellow',
    price_usd: 24.99,
    image_url: 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTozMDJkYzUwYWNlYjQwNjRiOjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjNiMWQ2NDU4ZDJmEAIYASIKaW1hZ2UvanBlZw==',
    description: `${COZY_CLOUD_GREY_DESC} Soft ivory shade for a clean, minimalist loungewear look.`
  },
  {
    label: 'Blush Pink',
    sku: 'PLUSH-OTK-PNK',
    title: 'Cozy Cloud Over-the-Knee Plush Slipper Socks – Blush Pink',
    price_usd: 24.99,
    image_url: 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTpmODMzOTVhZDljYTAwYzlhOjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjM4YmYwMDQxNmFmEAIYASIKaW1hZ2UvanBlZw==',
    description: `${COZY_CLOUD_GREY_DESC} Pastel rose hue ideal for gifting and cozy aesthetic sets.`
  },
  {
    label: 'Mocha Brown',
    sku: 'PLUSH-OTK-BRN',
    title: 'Cozy Cloud Over-the-Knee Plush Slipper Socks – Mocha Brown',
    price_usd: 24.99,
    image_url: 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTo3MGJhMTBkZmRkOGYyZjFjOjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjM4YmYwMDFiODdmEAIYASIKaW1hZ2UvanBlZw==',
    description: `${COZY_CLOUD_GREY_DESC} Rich, earthy teddy-bear brown for maximum winter warmth.`
  },
  {
    label: 'Onyx Black',
    sku: 'PLUSH-OTK-BLK',
    title: 'Cozy Cloud Over-the-Knee Plush Slipper Socks – Onyx Black',
    price_usd: 24.99,
    image_url: 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTozZmFhZDJmMjY0YzNlMmEzOjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjM4YmYwMDMyNTJmEAIYASIKaW1hZ2UvanBlZw==',
    description: `${COZY_CLOUD_GREY_DESC} Sleek, versatile dark shade that resists everyday wear.`
  }
];

// Abaya Constants (replaces duplicate Cozy Cloud)
const ABAYA_TITLE = 'Turkish Modest Abaya';
const ABAYA_IMG = 'https://istanbulstyles.com/cdn/shop/files/black-rhinestone-open-abaya-front.jpg?v=1785929817&width=1600';
const ABAYA_DESC = 'Black Rhinestone Trim Open Abaya with Bell Sleeves.';

// Luxury Contrast-Collar Embroidered Tracksuit Set Constants
const TRACKSUIT_CREAM_IMG = fs.existsSync(path.join(uploadsDir, 'tracksuit-cream.jpg'))
  ? '/uploads/tracksuit-cream.jpg'
  : 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTozYTRlZjU1MTFmODljYTk3OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjM2MTEzMDY2M2RmEAIYASIKaW1hZ2UvanBlZw==';
const TRACKSUIT_CREAM_DESC = 'Elevate your everyday loungewear with this two-piece knit tracksuit set.';

const TRACKSUIT_VARIANTS = [
  { label: 'Warm Cream & Espresso', title: 'Luxury Contrast-Collar Embroidered Tracksuit Set – Warm Cream & Espresso', price_usd: 68.0, image_url: TRACKSUIT_CREAM_IMG, description: TRACKSUIT_CREAM_DESC },
  { label: 'Onyx Black & Espresso', title: 'Luxury Contrast-Collar Embroidered Tracksuit Set – Onyx Black & Espresso', price_usd: 68.0, image_url: 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTozYTRlZjU1MTFmODljYTk3OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjM2MTEzMDY2M2RmEAIYASIKaW1hZ2UvanBlZw==', description: TRACKSUIT_CREAM_DESC },
  { label: 'Midnight Navy & Espresso', title: 'Luxury Contrast-Collar Embroidered Tracksuit Set – Midnight Navy & Espresso', price_usd: 68.0, image_url: 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTplZTEyZGYwZGM5NzQxYTFlOjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjM2MTEzMDc0OTRmEAIYASIKaW1hZ2UvanBlZw==', description: TRACKSUIT_CREAM_DESC },
  { label: 'Forest Green & Espresso', title: 'Luxury Contrast-Collar Embroidered Tracksuit Set – Forest Green & Espresso', price_usd: 68.0, image_url: 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTpjMjUxOWFiNWFiNjYyZmQ1OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjM2MTEzMDc4NDZmEAIYASIKaW1hZ2UvanBlZw==', description: TRACKSUIT_CREAM_DESC },
  { label: 'Heather Grey & Charcoal', title: 'Luxury Contrast-Collar Embroidered Tracksuit Set – Heather Grey & Charcoal', price_usd: 68.0, image_url: 'https://lens.usercontent.google.com/banana?agsi=CmdnbG9iYWw6OjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDAwZWI6MTo1ZDIwZTE2OTQxZTg2Y2FmOjAwMDA1NWNmZWM3MDAyNmQ6MDAwMDA1MmM1OTkwMzM2ODowMDA2NjM2MTEzMDVlYTRmEAIYASIKaW1hZ2UvanBlZw==', description: TRACKSUIT_CREAM_DESC }
];

// Polo Ralph Lauren / Tommy Hilfiger / J.Crew / Taylor Stitch Oxford Shirts Constants
const OXFORD_SHIRTS_TITLE = 'Polo Ralph Lauren Classic-Fit Oxford Shirt';
const OXFORD_SHIRTS_IMG = 'https://images.unsplash.com/photo-1596755094514-f87e34085b2c?auto=format&fit=crop&w=1000&q=80';
const OXFORD_SHIRTS_DESC = 'A signature breathable cotton oxford cloth button-down shirt tailored in a comfortable classic fit with a button-down point collar and embroidered chest pony.';

const OXFORD_SHIRTS_VARIANTS = [
  {
    label: 'Polo Ralph Lauren',
    title: 'Polo Ralph Lauren Classic-Fit Oxford Shirt',
    price_usd: 79.99,
    image_url: 'https://images.unsplash.com/photo-1596755094514-f87e34085b2c?auto=format&fit=crop&w=1000&q=80',
    description: 'A signature breathable cotton oxford cloth button-down shirt tailored in a comfortable classic fit with a button-down point collar and embroidered chest pony. (On sale from $130.00–$140.00)'
  },
  {
    label: 'Tommy Hilfiger',
    title: 'Tommy Hilfiger Heritage Regular-Fit Oxford Shirt',
    price_usd: 67.12,
    image_url: 'https://images.unsplash.com/photo-1602810318383-e386cc2a3ccf?auto=format&fit=crop&w=1000&q=80',
    description: 'A versatile regular-fit long-sleeve oxford weave shirt designed for business-casual and weekend wear, featuring a button-down collar and subtle flag logo detailing. (On sale from $89.50)'
  },
  {
    label: 'J.Crew',
    title: 'J.Crew Broken-In Organic Cotton Oxford Shirt',
    price_usd: 98.0,
    image_url: 'https://images.unsplash.com/photo-1620012253295-c15cc3e65df4?auto=format&fit=crop&w=1000&q=80',
    description: 'Crafted from soft, pre-washed organic cotton oxford cloth with a lived-in feel, available across Classic, Slim, Slim Untucked, Tall, and Relaxed fits.'
  },
  {
    label: 'Taylor Stitch',
    title: 'Taylor Stitch The Jack Organic Cotton Oxford Shirt',
    price_usd: 118.0,
    image_url: 'https://images.unsplash.com/photo-1598033129183-c4f50c736f10?auto=format&fit=crop&w=1000&q=80',
    description: 'Tailored everyday button-down made from heavy-duty organic cotton oxford fabric with a signature California collar and a clean, modern silhouette. ($118.00–$138.00 depending on fabric variant)'
  }
];

// JACK & JONES / Volcom / AG Jeans Chino Shorts Constants
const CHINO_SHORTS_TITLE = 'Relaxed Fit Chino shorts';
const CHINO_SHORTS_IMG = 'https://images.jackjones.com/12293005/4951310/001/jackjones-jpstollievancechinoshortsregsn-beige.png?v=1eef630a1e29839019749f5cbe6d27a6&format=auto&width=1100&quality=90&key=productTile_mainImage-WIDESCREEN&metadata=c2p&bg-color=%23f5f5f5&dpr=1.5';
const CHINO_SHORTS_DESC = 'Beige / LemonPepper.';

const CHINO_SHORTS_VARIANTS = [
  {
    label: 'Relaxed Fit Chino shorts',
    title: 'Blue / Dark Navy',
    price_usd: 50.0,
    image_url: 'https://www.cactws.co.uk/cdn/shop/files/WEB-Relaxed_Fit_Shorts_in_NAVY-70.jpg?v=1748439873&width=1600',
    description: 'Clean-lined, relaxed-fit chino shorts designed for everyday comfort and easy pairing with casual tees or button-downs; available in Pumice Stone, Black, Dark Navy, Lemon Pepper, and Agave Green. (Sale from $50.00)'
  },
  {
    label: 'Relaxed Fit Chino shorts',
    title: 'Aqua / Aqua Gray',
    price_usd: 50.0,
    image_url: 'https://images.jackjones.com/12293005/4963423/001/jackjones-jpstollievancechinoshortsregsn-turquiose.png?v=406ebfc76bb30d856413385f9e5eb633&format=auto&width=1100&quality=90&key=productTile_mainImage-WIDESCREEN&metadata=c2p&bg-color=%23f5f5f5&dpr=1.5',
    description: 'Modern-fit chino short trousers engineered with stretch fabric for mobility while maintaining a structured, tailored silhouette.'
  },
  {
    label: 'Relaxed Fit Chino shorts',
    title: 'Green / Agave Green',
    price_usd: 50.0,
    image_url: 'https://images.jackjones.com/12293005/5030044/001/jackjones-jpstollievancechinoshortsregsn-green.png?v=55d6662b852744fae313ea9aa42a440a&format=auto&width=1100&quality=90&key=productTile_mainImage-WIDESCREEN&metadata=c2p&bg-color=%23f5f5f5&dpr=1.5',
    description: 'Mid-rise tailored chino shorts offered in 7"–9" inseams with comfort-stretch twill and sateen fabric options. (Sale from $145.00)'
  }
];

const LEATHER_JACKET_IMG = 'https://images.unsplash.com/photo-1551028719-00167b16eac5?auto=format&fit=crop&w=1000&q=80';
const LEATHER_JACKET_DESC = 'Tailored in Istanbul from supple full-grain lambskin leather.';
const LEATHER_JACKET_VARIANTS = [
  {
    label: 'Classic Black',
    title: 'Turkish Genuine Lambskin Leather Jacket – Classic Black',
    price_usd: 145.0,
    image_url: LEATHER_JACKET_IMG,
    description: LEATHER_JACKET_DESC
  },
  {
    label: 'Espresso Brown',
    title: 'Turkish Genuine Lambskin Leather Jacket – Espresso Brown',
    price_usd: 145.0,
    image_url: 'https://images.unsplash.com/photo-1520975954732-35dd22299614?auto=format&fit=crop&w=1000&q=80',
    description: LEATHER_JACKET_DESC
  },
  {
    label: 'Cognac Tan',
    title: 'Turkish Genuine Lambskin Leather Jacket – Cognac Tan',
    price_usd: 155.0,
    image_url: 'https://images.unsplash.com/photo-1543076447-215ad9ba6923?auto=format&fit=crop&w=1000&q=80',
    description: LEATHER_JACKET_DESC
  }
];

const SNEAKER_WHITE_IMG = 'https://images.unsplash.com/photo-1549298916-b41d501d3772?auto=format&fit=crop&w=1000&q=80';
const SNEAKER_WHITE_DESC = 'Clean minimalist men’s low-top sneakers.';
const SNEAKER_VARIANTS = [
  { label: 'Pure White', title: 'Turkish Men’s Leather Low-Top Sneaker – Pure White', price_usd: 58.0, image_url: SNEAKER_WHITE_IMG, description: SNEAKER_WHITE_DESC },
  { label: 'Obsidian Black', title: 'Turkish Men’s Leather Low-Top Sneaker – Obsidian Black', price_usd: 58.0, image_url: 'https://images.unsplash.com/photo-1525966222134-fcfa99b8ae77?auto=format&fit=crop&w=1000&q=80', description: SNEAKER_WHITE_DESC },
  { label: 'Cloud Grey & Navy', title: 'Turkish Men’s Streetwear Running Sneaker – Cloud Grey & Navy', price_usd: 64.0, image_url: 'https://images.unsplash.com/photo-1542291026-7eec264c27ff?auto=format&fit=crop&w=1000&q=80', description: SNEAKER_WHITE_DESC }
];

const TSHIRT_WHITE_IMG = 'https://images.unsplash.com/photo-1521572163474-6864f9cf17ab?auto=format&fit=crop&w=1000&q=80';
const TSHIRT_WHITE_DESC = 'Crafted in Istanbul from heavyweight combed cotton jersey with a structured crew neck, relaxed drape, and reinforced shoulder seams.';
const TSHIRT_VARIANTS = [
  { label: 'Classic White', title: 'Turkish Heavyweight Cotton Men’s T-Shirt – Classic White', price_usd: 28.0, image_url: TSHIRT_WHITE_IMG, description: TSHIRT_WHITE_DESC },
  { label: 'Jet Black', title: 'Turkish Heavyweight Cotton Men’s T-Shirt – Jet Black', price_usd: 28.0, image_url: 'https://images.unsplash.com/photo-1583743814966-8936f5b7be1a?auto=format&fit=crop&w=1000&q=80', description: TSHIRT_WHITE_DESC },
  { label: 'Slate Charcoal', title: 'Turkish Heavyweight Cotton Men’s T-Shirt – Slate Charcoal', price_usd: 32.0, image_url: 'https://images.unsplash.com/photo-1618354691373-d851c5c3a990?auto=format&fit=crop&w=1000&q=80', description: TSHIRT_WHITE_DESC }
];

const SHIRT_WHITE_IMG = 'https://images.unsplash.com/photo-1602810318383-e386cc2a3ccf?auto=format&fit=crop&w=1000&q=80';
const SHIRT_WHITE_DESC = 'Tailored in Istanbul from crisp breathable cotton poplin.';
const SHIRT_VARIANTS = [
  { label: 'Crisp White', title: 'Turkish Tailored Poplin Men’s Shirt – Crisp White', price_usd: 54.0, image_url: SHIRT_WHITE_IMG, description: SHIRT_WHITE_DESC },
  { label: 'Sky Blue', title: 'Turkish Tailored Poplin Men’s Shirt – Sky Blue', price_usd: 54.0, image_url: 'https://images.unsplash.com/photo-1596755094514-f87e34085b2c?auto=format&fit=crop&w=1000&q=80', description: SHIRT_WHITE_DESC },
  { label: 'Midnight Navy', title: 'Turkish Tailored Oxford Men’s Shirt – Midnight Navy', price_usd: 58.0, image_url: 'https://images.unsplash.com/photo-1620012253295-c15cc3e65df4?auto=format&fit=crop&w=1000&q=80', description: SHIRT_WHITE_DESC }
];

const JEANS_INDIGO_IMG = 'https://images.unsplash.com/photo-1542272604-787c3835535d?auto=format&fit=crop&w=1000&q=80';
const JEANS_INDIGO_DESC = 'Tailored in Istanbul from durable stretch denim.';
const JEANS_VARIANTS = [
  { label: 'Classic Indigo', title: 'Turkish Slim-Fit Selvedge Men’s Jeans – Classic Indigo', price_usd: 74.0, image_url: JEANS_INDIGO_IMG, description: JEANS_INDIGO_DESC },
  { label: 'Washed Charcoal', title: 'Turkish Slim-Fit Selvedge Men’s Jeans – Washed Charcoal', price_usd: 74.0, image_url: 'https://images.unsplash.com/photo-1541099649105-f69ad21f3246?auto=format&fit=crop&w=1000&q=80', description: JEANS_INDIGO_DESC },
  { label: 'Deep Black', title: 'Turkish Slim-Fit Selvedge Men’s Jeans – Deep Black', price_usd: 79.0, image_url: 'https://images.unsplash.com/photo-1582552938357-32b906df40cb?auto=format&fit=crop&w=1000&q=80', description: JEANS_INDIGO_DESC }
];

const YAMA_VARIANTS = [
  { label: 'Warm Cream', title: 'YAMA Classic Ribbed Crew Socks – Warm Cream', price_usd: 12.0, image_url: YAMA_WARM_CREAM_IMG, description: YAMA_WARM_CREAM_DESC },
  { label: 'Onyx Black', title: 'YAMA Classic Ribbed Crew Socks – Onyx Black', price_usd: 12.0, image_url: YAMA_BLACK_IMG, description: YAMA_BLACK_DESC },
  { label: 'Burgundy & Forest Green', title: 'YAMA Two-Tone Colorblock Crew Socks – Burgundy & Forest Green', price_usd: 14.0, image_url: YAMA_COLORBLOCK_IMG, description: YAMA_COLORBLOCK_DESC },
  { label: 'Forest Green', title: 'YAMA Classic Ribbed Crew Socks – Forest Green', price_usd: 12.0, image_url: YAMA_FOREST_IMG, description: YAMA_FOREST_DESC },
  { label: 'Heather Grey', title: 'YAMA Everyday Low-Cut Ankle Socks – Heather Grey', price_usd: 9.0, image_url: YAMA_GREY_IMG, description: YAMA_GREY_DESC }
];

const PRODUCT_VARIANTS_MAP = {
  'Premium Turkish Suits for Men': [
    { label: 'Black', title: 'Eclipse Black Men Suit Made in Turkey Turkey Suits for Men', price_usd: 499.0, image_url: 'https://turningpointmaninfashion.com/cdn/shop/files/43fa3163-e118-4c39-93ce-0743c25148bf.png?v=1790635585&width=493', description: 'Premium suit crafted in Turkey.' },
    { label: 'Black Lapel', title: 'Men Burgundy Tuxedo Black Lapel Suit', price_usd: 499.0, image_url: 'https://turningpointmaninfashion.com/cdn/shop/files/f9264eec-b92a-458f-800e-0caf0ec95b55.png?v=1790635789&width=493', description: 'Burgundy tuxedo suit crafted in Turkey.' },
    { label: 'Ivory Mist', title: 'Ivory Mist Full Suit Made in Turkey', price_usd: 499.0, image_url: 'https://turningpointmaninfashion.com/cdn/shop/files/b1f2cda0-6e99-438d-972c-4ab8d885e833.png?v=1790635706&width=493', description: 'Ivory mist suit crafted in Turkey.' },
    { label: 'Obsidian and Ivory', title: 'Obsidian & Ivory Full Suit Made in Turkey', price_usd: 499.0, image_url: 'https://turningpointmaninfashion.com/cdn/shop/files/c4b52156-a933-4874-b0c8-803689e34ab1.png?v=1790635829&width=493', description: 'Obsidian & ivory suit crafted in Turkey.' }
  ],
  'YAMA Classic Ribbed Crew Socks – Warm Cream': YAMA_VARIANTS,
  'YAMA Classic Ribbed Crew Socks Warm Cream': YAMA_VARIANTS,
  [CHINO_SHORTS_TITLE]: CHINO_SHORTS_VARIANTS,
  [OXFORD_SHIRTS_TITLE]: OXFORD_SHIRTS_VARIANTS,
  [COZY_CLOUD_TITLE]: COZY_CLOUD_VARIANTS,
  'Luxury Contrast-Collar Embroidered Tracksuit Set – Warm Cream & Espresso': TRACKSUIT_VARIANTS,
  'Turkish Men’s Leather Low-Top Sneaker – Pure White': SNEAKER_VARIANTS,
  'Turkish Genuine Lambskin Leather Jacket – Classic Black': LEATHER_JACKET_VARIANTS,
  'Turkish Heavyweight Cotton Men’s T-Shirt – Classic White': TSHIRT_VARIANTS,
  'Turkish Tailored Poplin Men’s Shirt – Crisp White': SHIRT_VARIANTS,
  'Turkish Slim-Fit Selvedge Men’s Jeans – Classic Indigo': JEANS_VARIANTS
};

db.prepare(`
  UPDATE products
  SET title = 'Premium Turkish Suits for Men',
      badge = 'Export Quality',
      category = 'Apparel & Textiles',
      price_usd = 499.00,
      description = 'Majestic Violet Full Suit Made in Turkey.',
      image_url = 'https://turningpointmaninfashion.com/cdn/shop/files/362ed1ac-efbf-4307-855d-b2c99cd97a46.png?v=1790860929&width=493'
  WHERE LOWER(title) = LOWER('Premium Turkish Suits for Men');
`).run();

db.prepare(`
  UPDATE products
  SET price_usd = 28.00,
      description = ?,
      image_url = ?,
      variants_json = ?
  WHERE title = 'Turkish Heavyweight Cotton Men’s T-Shirt – Classic White';
`).run(TSHIRT_WHITE_DESC, TSHIRT_WHITE_IMG, JSON.stringify(TSHIRT_VARIANTS));

db.prepare(`
  UPDATE products
  SET title = ?,
      badge = 'Export Quality',
      category = 'Apparel & Textiles',
      stock = 12,
      price_usd = 50.0,
      description = ?,
      image_url = ?,
      variants_json = ?
  WHERE title = 'Kayseri Handwoven Turkish Carpet (200x300 cm)'
`).run(
  CHINO_SHORTS_TITLE,
  CHINO_SHORTS_DESC,
  CHINO_SHORTS_IMG,
  JSON.stringify(CHINO_SHORTS_VARIANTS)
);

function replaceDuplicateTracksuitWithOxfordShirts() {
  const duplicateTracksuits = db.prepare(`
    SELECT id, title, stock
    FROM products
    WHERE title = 'Luxury Contrast-Collar Embroidered Tracksuit Set – Warm Cream & Espresso'
    ORDER BY id ASC
  `).all();

  if (duplicateTracksuits.length > 1) {
    const targetDup = duplicateTracksuits.find((p) => Number(p.stock) === 50) || duplicateTracksuits[1];
    db.prepare(`
      UPDATE products
      SET title = ?,
          badge = 'Export Quality',
          category = 'Apparel & Textiles',
          stock = 50,
          price_usd = 79.99,
          description = ?,
          image_url = ?,
          variants_json = ?
      WHERE id = ?
    `).run(
      OXFORD_SHIRTS_TITLE,
      OXFORD_SHIRTS_DESC,
      OXFORD_SHIRTS_IMG,
      JSON.stringify(OXFORD_SHIRTS_VARIANTS),
      targetDup.id
    );
  }
}

function deduplicateCozyCloudProducts() {
  const rows = db.prepare(`
    SELECT id
    FROM products
    WHERE title = ?
    ORDER BY id ASC
  `).all(COZY_CLOUD_TITLE);

  const variantsJson = JSON.stringify(COZY_CLOUD_VARIANTS);

  if (rows.length > 2) {
    const extraIds = rows.slice(2).map((r) => r.id);
    const placeholders = extraIds.map(() => '?').join(',');
    db.prepare(`DELETE FROM products WHERE id IN (${placeholders})`).run(...extraIds);
  }

  const keptRows = db.prepare(`
    SELECT id
    FROM products
    WHERE title = ?
    ORDER BY id ASC
  `).all(COZY_CLOUD_TITLE);

  if (keptRows[0]) {
    db.prepare(`
      UPDATE products
      SET badge = COALESCE(NULLIF(badge, ''), 'Export Quality'),
          category = COALESCE(NULLIF(category, ''), 'Apparel & Textiles'),
          stock = 100,
          price_usd = 24.99,
          description = ?,
          image_url = ?,
          variants_json = ?
      WHERE id = ?
    `).run(COZY_CLOUD_GREY_DESC, COZY_CLOUD_GREY_IMG, variantsJson, keptRows[0].id);
  }

  if (keptRows[1]) {
    db.prepare(`
      UPDATE products
      SET title = ?,
          badge = 'Export Quality',
          category = 'Modest Wear',
          stock = 50,
          price_usd = 68.99,
          description = ?,
          image_url = ?,
          variants_json = '[]'
      WHERE id = ?
    `).run(ABAYA_TITLE, ABAYA_DESC, ABAYA_IMG, keptRows[1].id);
  }
}

function restoreYamaProduct() {
  const existing = db.prepare(`
    SELECT id FROM products
    WHERE title LIKE 'YAMA Classic Ribbed Crew Socks%'
    LIMIT 1
  `).get();

  const variantsJson = JSON.stringify(YAMA_VARIANTS);

  if (existing) {
    db.prepare(`
      UPDATE products
      SET title = 'YAMA Classic Ribbed Crew Socks – Warm Cream',
          badge = COALESCE(NULLIF(badge, ''), 'Artisan'),
          category = COALESCE(NULLIF(category, ''), 'Apparel & Textiles'),
          stock = CASE WHEN stock IS NULL OR stock <= 0 THEN 12 ELSE stock END,
          price_usd = 12.0,
          description = ?,
          image_url = ?,
          variants_json = ?
      WHERE id = ?
    `).run(YAMA_WARM_CREAM_DESC, YAMA_WARM_CREAM_IMG, variantsJson, existing.id);
  } else {
    db.prepare(`
      INSERT INTO products (title, badge, category, stock, price_usd, description, image_url, variants_json)
      VALUES (?, 'Artisan', 'Apparel & Textiles', 12, 12.0, ?, ?, ?)
    `).run('YAMA Classic Ribbed Crew Socks – Warm Cream', YAMA_WARM_CREAM_DESC, YAMA_WARM_CREAM_IMG, variantsJson);
  }
}

function seedProductVariants() {
  restoreYamaProduct();
  replaceDuplicateTracksuitWithOxfordShirts();
  deduplicateCozyCloudProducts();
  const updateStmt = db.prepare('UPDATE products SET variants_json = ? WHERE id = ?');
  const allProds = db.prepare('SELECT id, title, variants_json FROM products').all();
  for (const p of allProds) {
    const matched = PRODUCT_VARIANTS_MAP[p.title];
    if (matched) updateStmt.run(JSON.stringify(matched), p.id);
  }
}

const productCount = db.prepare('SELECT COUNT(*) AS count FROM products').get().count;
if (productCount === 0) {
  const insertProduct = db.prepare(`
    INSERT INTO products (title, badge, category, stock, price_usd, description, image_url, variants_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const seedItems = [
    ['Premium Turkish Suits for Men', 'Export Quality', 'Apparel & Textiles', 59, 499.00, 'Majestic Violet Full Suit Made in Turkey.', 'https://turningpointmaninfashion.com/cdn/shop/files/362ed1ac-efbf-4307-855d-b2c99cd97a46.png?v=1790860929&width=493'],
    ['YAMA Classic Ribbed Crew Socks – Warm Cream', 'Artisan', 'Apparel & Textiles', 12, 12.0, YAMA_WARM_CREAM_DESC, YAMA_WARM_CREAM_IMG],
    [CHINO_SHORTS_TITLE, 'Export Quality', 'Apparel & Textiles', 12, 35.0, CHINO_SHORTS_DESC, CHINO_SHORTS_IMG],
    [OXFORD_SHIRTS_TITLE, 'Export Quality', 'Apparel & Textiles', 50, 79.99, OXFORD_SHIRTS_DESC, OXFORD_SHIRTS_IMG],
    [COZY_CLOUD_TITLE, 'Export Quality', 'Apparel & Textiles', 100, 24.99, COZY_CLOUD_GREY_DESC, COZY_CLOUD_GREY_IMG],
    [ABAYA_TITLE, 'Export Quality', 'Modest Wear', 50, 68.99, ABAYA_DESC, ABAYA_IMG],
    ['Luxury Contrast-Collar Embroidered Tracksuit Set – Warm Cream & Espresso', 'Export Quality', 'Apparel & Textiles', 75, 68.0, TRACKSUIT_CREAM_DESC, TRACKSUIT_CREAM_IMG],
    ['Turkish Men’s Leather Low-Top Sneaker – Pure White', 'Best Seller', 'Apparel & Textiles', 80, 58.0, SNEAKER_WHITE_DESC, SNEAKER_WHITE_IMG],
    ['Turkish Genuine Lambskin Leather Jacket – Classic Black', 'Genuine Leather', 'Apparel & Textiles', 73, 145.0, LEATHER_JACKET_DESC, LEATHER_JACKET_IMG],
    ['Turkish Heavyweight Cotton Men’s T-Shirt – Classic White', 'Export Quality', 'Apparel & Textiles', 25, 28.0, TSHIRT_WHITE_DESC, TSHIRT_WHITE_IMG],
    ['Turkish Tailored Poplin Men’s Shirt – Crisp White', 'Export Grade', 'Apparel & Textiles', 18, 54.0, SHIRT_WHITE_DESC, SHIRT_WHITE_IMG],
    ['Turkish Slim-Fit Selvedge Men’s Jeans – Classic Indigo', 'Export Quality', 'Apparel & Textiles', 18, 74.0, JEANS_INDIGO_DESC, JEANS_INDIGO_IMG]
  ];
  const tx = db.transaction((items) => {
    for (const item of items) {
      const variantsJson = JSON.stringify(PRODUCT_VARIANTS_MAP[item[0]] || []);
      insertProduct.run(...item, variantsJson);
    }
  });
  tx(seedItems);
}

seedProductVariants();

const CURRENCY_RATES = {
  USD: { rate: 1, symbol: '$', zeroDecimal: false },
  TRY: { rate: 50.9965, symbol: '₺', zeroDecimal: false },
  ETB: { rate: 164.6061, symbol: 'ETB ', zeroDecimal: false },
  EUR: { rate: 0.9255, symbol: '€', zeroDecimal: false },
  GBP: { rate: 0.772235, symbol: '£', zeroDecimal: false },
  AED: { rate: 3.6725, symbol: 'AED ', zeroDecimal: false },
  SAR: { rate: 3.7613, symbol: 'SAR ', zeroDecimal: false },
  AUD: { rate: 1.5382, symbol: 'A$', zeroDecimal: false }
};

function toMinorUnits(amountMajor, currency) {
  const cur = (currency || 'USD').toUpperCase();
  const info = CURRENCY_RATES[cur] || CURRENCY_RATES.USD;
  return info.zeroDecimal ? Math.round(amountMajor) : Math.round(Number(amountMajor) * 100);
}

function parseProductVariants(variantsJson) {
  try {
    const parsed = JSON.parse(variantsJson || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function resolveVariantPriceUsd(product, rawItem) {
  const basePrice = Number(product.price_usd || 0);
  const baseImage = product.image_url || '';
  const variants = parseProductVariants(product.variants_json);
  if (!variants.length) {
    return { priceUsd: basePrice, title: product.title, label: '', image_url: baseImage };
  }

  const reqLabel = String(rawItem.variant_label || rawItem.label || '').trim().toLowerCase();
  const reqTitle = String(rawItem.variant_title || rawItem.title || '').trim().toLowerCase();
  const reqImg = String(rawItem.image_url || '').trim();

  let matched = null;
  if (reqLabel) matched = variants.find((v) => String(v.label || '').trim().toLowerCase() === reqLabel);
  if (!matched && reqTitle) matched = variants.find((v) => String(v.title || '').trim().toLowerCase() === reqTitle);
  if (!matched && reqImg) matched = variants.find((v) => String(v.image_url || '').trim() === reqImg);

  if (matched && Number.isFinite(Number(matched.price_usd)) && Number(matched.price_usd) > 0) {
    return {
      priceUsd: Number(matched.price_usd),
      title: matched.title || product.title,
      label: matched.label || '',
      image_url: matched.image_url || reqImg || baseImage
    };
  }
  return { priceUsd: basePrice, title: product.title, label: '', image_url: reqImg || baseImage };
}

function computeCartPricing(items = [], currency = 'USD', promoCode = '', baseUrl = PUBLIC_BASE_URL) {
  if (!Array.isArray(items) || items.length === 0) {
    return { error: 'Your cart is empty.' };
  }
  const cur = String(currency || 'USD').toUpperCase();
  const rateInfo = CURRENCY_RATES[cur] || CURRENCY_RATES.USD;

  let subtotalMajor = 0;
  const lineItems = [];
  const normalizedItems = [];

  for (const rawItem of items) {
    const productId = Number(rawItem.product_id || rawItem.id);
    const qty = Math.max(1, parseInt(rawItem.qty || rawItem.quantity || 1, 10));
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
    if (!product) return { error: `Product #${productId} not found.` };
    if (product.stock < qty) return { error: `Insufficient stock for ${product.title}.` };

    const resolved = resolveVariantPriceUsd(product, rawItem);
    const unitUsd = Number(resolved.priceUsd || product.price_usd || 0);
    const unitMajor = Number((unitUsd * rateInfo.rate).toFixed(2));
    const unitAmountMinor = Math.max(1, toMinorUnits(unitMajor, cur));
    const lineSubtotalMajor = Number((unitMajor * qty).toFixed(2));
    subtotalMajor = Number((subtotalMajor + lineSubtotalMajor).toFixed(2));

    normalizedItems.push({
      product_id: product.id,
      title: resolved.title,
      variant_label: resolved.label,
      image_url: resolved.image_url,
      qty,
      unit_price_usd: unitUsd,
      unit_amount_major: unitMajor,
      line_total_major: lineSubtotalMajor
    });

    const safeImg = toHttpsImageUrl(resolved.image_url || product.image_url, baseUrl);
    lineItems.push({
      price_data: {
        currency: cur.toLowerCase(),
        product_data: {
          name: resolved.title,
          description: product.category || 'ALFAIZ Export Item',
          ...(safeImg ? { images: [safeImg] } : {})
        },
        unit_amount: unitAmountMinor
      },
      quantity: qty
    });
  }

  const codeUpper = String(promoCode || '').trim().toUpperCase();
  const discountMajor = codeUpper === 'ALFAIZ10' ? Number((subtotalMajor * 0.1).toFixed(2)) : 0;
  const totalMajor = Math.max(0.5, Number((subtotalMajor - discountMajor).toFixed(2)));

  if (discountMajor > 0 && subtotalMajor > 0) {
    const ratio = totalMajor / subtotalMajor;
    for (const li of lineItems) {
      const currentMinor = Number(li.price_data.unit_amount || 0);
      li.price_data.unit_amount = Math.max(1, Math.round(currentMinor * ratio));
    }
  }

  return {
    currency: cur,
    subtotal_amount: subtotalMajor,
    discount_amount: discountMajor,
    total_amount: totalMajor,
    items: normalizedItems,
    lineItems
  };
}

function parseOrderItems(itemsJson) {
  try {
    const parsed = JSON.parse(itemsJson || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function appendTrackingStep(orderId, status, location, note) {
  const idNum = Number(orderId);
  if (!idNum) return;
  const order = db.prepare('SELECT tracking_history FROM orders WHERE id = ?').get(idNum);
  if (!order) return;
  let history = [];
  try {
    history = JSON.parse(order.tracking_history || '[]');
    if (!Array.isArray(history)) history = [];
  } catch {
    history = [];
  }
  history.push({
    status,
    location: location || 'Istanbul International Hub, Turkey',
    note: note || `Shipment status updated to ${status}`,
    timestamp: new Date().toISOString()
  });
  db.prepare('UPDATE orders SET status = ?, tracking_history = ? WHERE id = ?').run(status, JSON.stringify(history), idNum);
}

function parseTrackingHistory(order) {
  let history = [];
  try {
    history = JSON.parse(order.tracking_history || '[]');
    if (!Array.isArray(history)) history = [];
  } catch {
    history = [];
  }
  if (history.length === 0) {
    history.push({
      status: order.status || 'Order Created',
      location: 'Istanbul Fulfillment Center, Turkey',
      note: order.payment_status === 'PAID' ? 'Payment verified. Preparing export packaging.' : 'Order created. Awaiting payment confirmation.',
      timestamp: order.created_at || new Date().toISOString()
    });
  }
  return history;
}

function postOrderRevenueJournal(order) {
  if (!order || !order.id) return;
  const exists = db.prepare(
    `SELECT id FROM journal_entries WHERE reference_order_id = ? LIMIT 1`
  ).get(order.id);
  if (exists) return;

  const total = Number(order.total_amount || 0);
  const discount = Number(order.discount_amount || 0);
  const cur = String(order.currency || 'USD').toUpperCase();
  const desc = `Order ${order.order_code} (${order.customer_name || 'Customer'})`;
  const entryDate = new Date().toISOString().slice(0, 10);

  const ins = db.prepare(`
    INSERT INTO journal_entries (entry_date, description, account_name, entry_type, amount, currency, reference_order_id, is_closing)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0)
  `);

  const tx = db.transaction(() => {
    ins.run(entryDate, desc, 'Cash / Bank', 'DEBIT', total, cur, order.id);
    if (discount > 0) {
      ins.run(entryDate, `${desc} - Promo Discount`, 'Discounts', 'DEBIT', discount, cur, order.id);
    }
    ins.run(entryDate, desc, 'Sales Revenue', 'CREDIT', Number((total + discount).toFixed(2)), cur, order.id);
  });
  tx();
}

// Stripe webhook must come before express.json()
app.post('/api/webhooks/stripe', express.raw({ type: 'application/json' }), (req, res) => {
  if (!stripe || !STRIPE_WEBHOOK_SECRET) {
    return res.status(500).json({ error: 'Stripe or STRIPE_WEBHOOK_SECRET is not configured.' });
  }
  const sig = req.headers['stripe-signature'];
  let event;
  try {
    event = stripe.webhooks.constructEvent(req.body, sig, STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }
  const alreadyProcessed = db.prepare('SELECT event_id FROM webhook_events WHERE event_id = ?').get(event.id);
  if (alreadyProcessed) return res.status(200).json({ received: true, duplicate: true });
  db.prepare('INSERT INTO webhook_events (event_id, event_type) VALUES (?, ?)').run(event.id, event.type);

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const orderId = Number(session.metadata?.order_id || 0);
    const sourcingId = Number(session.metadata?.sourcing_id || 0);
    if (orderId) {
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
      if (order && order.payment_status !== 'PAID') {
        db.prepare(`UPDATE orders SET payment_status = 'PAID', status = 'Confirmed & Preparing', amount_paid = COALESCE(total_amount, amount_paid), stripe_session_id = ? WHERE id = ?`).run(session.id, orderId);
        appendTrackingStep(orderId, 'Confirmed & Preparing', 'Istanbul Warehouse, Turkey', 'Stripe card payment confirmed. Preparing export dispatch.');
        const paidOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
        postOrderRevenueJournal(paidOrder);
        const items = parseOrderItems(order.items_json);
        const decStock = db.prepare('UPDATE products SET stock = MAX(0, stock - ?) WHERE id = ?');
        for (const item of items) {
          if (item.product_id && item.qty > 0) decStock.run(Number(item.qty), Number(item.product_id));
        }
      }
    }
    if (sourcingId) {
      db.prepare(`UPDATE sourcing_requests SET quote_status = 'PAID', order_id = COALESCE(order_id, ?) WHERE id = ?`).run(orderId || null, sourcingId);
    }
  }
  return res.status(200).json({ received: true });
});

app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use('/uploads', express.static(uploadsDir));
app.use(express.static(clientDir));

function authenticateToken(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!token) return res.status(401).json({ error: 'Authentication required. Please sign in.' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session token.' });
  }
}

app.get('/', (req, res, next) => {
  const indexPath = path.join(clientDir, 'index.html');
  if (fs.existsSync(indexPath)) return res.sendFile(indexPath);
  return next();
});

app.get('/api/health', (req, res) => res.json({ ok: true, service: 'alfaiz-server', port: PORT, dataDir }));

app.post('/api/auth/register', (req, res) => {
  const { name, full_name, email, password, phone } = req.body || {};
  const displayName = String(full_name || name || '').trim();
  if (!displayName || !email || !password) return res.status(400).json({ error: 'Name, email, and password are required.' });
  const normalizedEmail = String(email).trim().toLowerCase();
  if (db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail)) return res.status(409).json({ error: 'An account with this email already exists.' });
  const phoneValue = phone && String(phone).trim() ? String(phone).trim() : 'N/A';
  const passwordHash = bcrypt.hashSync(String(password), 10);
  const info = db.prepare('INSERT INTO users (full_name, email, phone, password_hash) VALUES (?, ?, ?, ?)').run(displayName, normalizedEmail, phoneValue, passwordHash);
  const user = { id: info.lastInsertRowid, full_name: displayName, name: displayName, email: normalizedEmail, phone: phoneValue, role: 'customer' };
  const token = jwt.sign(user, JWT_SECRET, { expiresIn: '7d' });
  res.status(201).json({ token, user });
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' });
  const normalizedEmail = String(email).trim().toLowerCase();
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(normalizedEmail);
  if (!row || !bcrypt.compareSync(String(password), row.password_hash)) return res.status(401).json({ error: 'Invalid email or password.' });
  const user = { id: row.id, full_name: row.full_name, name: row.full_name, email: row.email, phone: row.phone || 'N/A', role: 'customer' };
  const token = jwt.sign(user, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user });
});

app.get('/api/auth/me', authenticateToken, (req, res) => {
  const row = db.prepare('SELECT id, full_name, email, phone FROM users WHERE id = ?').get(req.user.id);
  if (!row) return res.status(404).json({ error: 'User not found.' });
  res.json({ user: { ...row, name: row.full_name } });
});

app.get('/api/products', (req, res) => {
  const products = db.prepare('SELECT * FROM products ORDER BY id ASC').all();
  const ratesMap = Object.fromEntries(Object.entries(CURRENCY_RATES).map(([k, v]) => [k, v.rate]));
  res.json({ products, rates: ratesMap });
});

app.post('/api/checkout/preview', authenticateToken, (req, res) => {
  const { items = [], currency = 'USD', promoCode = '' } = req.body || {};
  const baseUrl = getBaseUrl(req);
  const pricing = computeCartPricing(items, currency, promoCode, baseUrl);
  if (pricing.error) return res.status(400).json({ error: pricing.error });
  return res.json({
    currency: pricing.currency,
    subtotal_amount: pricing.subtotal_amount,
    discount_amount: pricing.discount_amount,
    total_amount: pricing.total_amount,
    items: pricing.items
  });
});

app.post('/api/checkout/session', authenticateToken, async (req, res) => {
  try {
    if (!stripe) return res.status(500).json({ error: 'STRIPE_SECRET_KEY is not configured in .env.' });
    const { items = [], currency = 'USD', promoCode = '', shippingCity = '' } = req.body || {};
    const baseUrl = getBaseUrl(req);
    const pricing = computeCartPricing(items, currency, promoCode, baseUrl);
    if (pricing.error) return res.status(400).json({ error: pricing.error });

    const cur = pricing.currency;
    const subtotalMajor = pricing.subtotal_amount;
    const discountMajor = pricing.discount_amount;
    const totalMajor = pricing.total_amount;
    const normalizedItems = pricing.items;
    const lineItems = pricing.lineItems;

    const customerName = req.user.full_name || req.user.name || 'Customer';
    const orderCode = `ALF-${crypto.randomInt(10000, 99999)}`;
    const trackingNumber = `TRK-${crypto.randomInt(10000000, 99999999)}`;
    const initialHistory = JSON.stringify([{ status: 'Pending Payment', location: 'Istanbul Fulfillment Center, Turkey', note: 'Checkout session created. Awaiting Stripe card confirmation.', timestamp: new Date().toISOString() }]);

    const info = db.prepare(`
      INSERT INTO orders (order_code, user_id, customer_name, customer_email, shipping_city, currency, subtotal_amount, discount_amount, total_amount, payment_method, payment_status, status, carrier, tracking_number, estimated_delivery, tracking_history, items_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'stripe', 'PENDING', 'Pending Payment', ?, ?, ?, ?, ?)
    `).run(orderCode, req.user.id, customerName, req.user.email || '', String(shippingCity || '').trim() || 'Global Delivery', cur, subtotalMajor, discountMajor, totalMajor, 'ALFAIZ Express Logistics', trackingNumber, '3-7 Business Days', initialHistory, JSON.stringify(normalizedItems));

    const orderId = info.lastInsertRowid;
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      customer_email: req.user.email || undefined,
      line_items: lineItems,
      metadata: { order_id: String(orderId), order_code: orderCode, user_id: String(req.user.id) },
      success_url: `${baseUrl}/?order_id=${orderId}&order_code=${encodeURIComponent(orderCode)}&checkout=success`,
      cancel_url: `${baseUrl}/?order_id=${orderId}&order_code=${encodeURIComponent(orderCode)}&checkout=cancelled`
    });
    db.prepare('UPDATE orders SET stripe_session_id = ? WHERE id = ?').run(session.id, orderId);
    res.json({
      id: session.id,
      url: session.url,
      order_id: orderId,
      order_code: orderCode,
      currency: cur,
      subtotal_amount: subtotalMajor,
      discount_amount: discountMajor,
      total_amount: totalMajor,
      items: normalizedItems
    });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to create checkout session.' });
  }
});

app.get('/api/orders/:id', authenticateToken, (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(req.params.id));
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  if (order.user_id && order.user_id !== req.user.id && req.user.role !== 'admin') return res.status(403).json({ error: 'Not authorized to view this order.' });
  res.json({ ...order, items: parseOrderItems(order.items_json), tracking_history: parseTrackingHistory(order) });
});

app.get('/api/orders/track/:code', (req, res) => {
  const code = String(req.params.code || '').trim().toUpperCase();
  if (!code) return res.status(400).json({ error: 'Order code is required.' });
  const order = db.prepare(`SELECT id, order_code, status, payment_status, currency, total_amount, amount_paid, shipping_city, carrier, tracking_number, estimated_delivery, tracking_history, items_json, created_at FROM orders WHERE UPPER(order_code) = ?`).get(code);
  if (!order) return res.status(404).json({ error: `No order found with code "${code}".` });
  res.json({ ...order, items: parseOrderItems(order.items_json), tracking_history: parseTrackingHistory(order) });
});

app.get('/api/my-orders', authenticateToken, (req, res) => {
  const rows = db.prepare(`SELECT id, order_code, status, payment_status, currency, total_amount, shipping_city, carrier, tracking_number, estimated_delivery, items_json, created_at FROM orders WHERE user_id = ? ORDER BY id DESC`).all(req.user.id);
  res.json({ orders: rows.map((o) => ({ ...o, items: parseOrderItems(o.items_json) })) });
});

function requireAdminPasskey(req, res, next) {
  const provided = String(req.headers['x-admin-passkey'] || '').trim();
  if (!provided || provided !== ADMIN_PASSKEY) return res.status(401).json({ error: 'Invalid passkey.' });
  return next();
}

app.patch('/api/orders/:id/tracking', requireAdminPasskey, (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId) || orderId <= 0) return res.status(400).json({ error: 'Invalid order ID.' });
  const { status, location, note, carrier, tracking_number, estimated_delivery } = req.body || {};
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) return res.status(404).json({ error: 'Order not found.' });
  db.prepare(`UPDATE orders SET carrier = COALESCE(?, carrier), tracking_number = COALESCE(?, tracking_number), estimated_delivery = COALESCE(?, estimated_delivery) WHERE id = ?`).run(carrier ? String(carrier).trim() : null, tracking_number ? String(tracking_number).trim() : null, estimated_delivery ? String(estimated_delivery).trim() : null, order.id);
  if (status && String(status).trim()) appendTrackingStep(order.id, String(status).trim(), location ? String(location).trim() : 'Istanbul International Hub, Turkey', note ? String(note).trim() : `Shipment status updated to ${String(status).trim()}.`);
  const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  res.json({ ok: true, order: { ...updated, items: parseOrderItems(updated.items_json), tracking_history: parseTrackingHistory(updated) } });
});

const upload = multer({ dest: uploadsDir, limits: { fileSize: 25 * 1024 * 1024 } });

app.post('/api/sourcing', authenticateToken, upload.array('media', 8), (req, res) => {
  const { product_name, quantity, target_budget, delivery_destination, shipping_speed, notes } = req.body || {};
  if (!product_name || !delivery_destination) return res.status(400).json({ error: 'Product name and delivery destination are required.' });
  const files = (req.files || []).map((f) => `/uploads/${f.filename}`);
  const info = db.prepare(`INSERT INTO sourcing_requests (user_id, product_name, quantity, target_budget, delivery_destination, shipping_speed, notes, media_files, quote_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_REVIEW')`).run(req.user.id, String(product_name).trim(), Math.max(1, parseInt(quantity || 1, 10)), String(target_budget || '').trim(), String(delivery_destination).trim(), String(shipping_speed || 'Express VIP Courier (2-4 Days)').trim(), String(notes || '').trim(), JSON.stringify(files));
  res.status(201).json({ ok: true, id: info.lastInsertRowid, quote_status: 'PENDING_REVIEW', files });
});

app.get('/api/my-sourcing', authenticateToken, (req, res) => {
  const items = db.prepare(`SELECT * FROM sourcing_requests WHERE user_id = ? ORDER BY id DESC`).all(req.user.id);
  res.json({ sourcingRequests: items });
});

app.post('/api/contact', authenticateToken, (req, res) => {
  const { channel, department, subject, message } = req.body || {};
  if (!message || !String(message).trim()) return res.status(400).json({ error: 'Message is required.' });
  const ticketCode = `TKT-${crypto.randomInt(10000, 99999)}`;
  const senderName = req.user.full_name || req.user.name || 'Member';
  const senderContact = req.user.email || req.user.phone || '';
  const info = db.prepare(`INSERT INTO support_requests (ticket_code, channel, department, sender_name, sender_contact, subject, message) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    ticketCode,
    String(channel || 'EMAIL').trim(),
    String(department || 'General Desk').trim(),
    senderName,
    senderContact,
    String(subject || 'Inquiry').trim(),
    String(message).trim()
  );
  res.status(201).json({ ok: true, id: info.lastInsertRowid, ticket_code: ticketCode });
});

app.get('/api/admin/overview', requireAdminPasskey, (req, res) => {
  const rawOrders = db.prepare('SELECT * FROM orders ORDER BY id DESC').all();
  const orders = rawOrders.map((o) => ({
    ...o,
    items: parseOrderItems(o.items_json),
    exception_alerts: o.exception_flag ? [{ type: o.exception_flag, message: o.exception_note || `Order flagged with ${o.exception_flag}` }] : []
  }));
  res.json({
    orders,
    users: db.prepare('SELECT id, full_name, email, phone, created_at FROM users ORDER BY id DESC').all(),
    products: db.prepare('SELECT * FROM products ORDER BY id ASC').all(),
    sourcingRequests: db.prepare('SELECT * FROM sourcing_requests ORDER BY id DESC').all(),
    tickets: db.prepare('SELECT * FROM support_requests ORDER BY id DESC').all()
  });
});

app.get('/api/admin/accounting/summary', requireAdminPasskey, (req, res) => {
  const entries = db.prepare(`
    SELECT * FROM journal_entries
    ORDER BY entry_date DESC, id DESC
  `).all();

  const accounts = {};
  let totalDebit = 0;
  let totalCredit = 0;

  for (const e of entries) {
    const amt = Number(e.amount || 0);
    if (!accounts[e.account_name]) {
      accounts[e.account_name] = { account_name: e.account_name, debit: 0, credit: 0 };
    }
    if (e.entry_type === 'DEBIT') {
      accounts[e.account_name].debit += amt;
      totalDebit += amt;
    } else {
      accounts[e.account_name].credit += amt;
      totalCredit += amt;
    }
  }

  const revenue = Number((accounts['Sales Revenue'] ? accounts['Sales Revenue'].credit - accounts['Sales Revenue'].debit : 0).toFixed(2));
  const discounts = Number((accounts['Discounts'] ? accounts['Discounts'].debit - accounts['Discounts'].credit : 0).toFixed(2));
  const expenses = Number((accounts['Expenses'] ? accounts['Expenses'].debit - accounts['Expenses'].credit : 0).toFixed(2));

  const unpaidRow = db.prepare(`
    SELECT COALESCE(SUM(total_amount), 0) AS total
    FROM orders
    WHERE UPPER(COALESCE(payment_status, 'PENDING')) != 'PAID'
  `).get();

  res.json({
    kpis: {
      revenue,
      discounts,
      expenses,
      netProfit: Number((revenue - discounts - expenses).toFixed(2)),
      unpaidReceivables: Number((unpaidRow?.total || 0).toFixed(2)),
      totalDebit: Number(totalDebit.toFixed(2)),
      totalCredit: Number(totalCredit.toFixed(2)),
      isBalanced: Math.abs(totalDebit - totalCredit) < 0.01
    },
    trialBalance: Object.values(accounts).map((a) => ({
      ...a,
      debit: Number(a.debit.toFixed(2)),
      credit: Number(a.credit.toFixed(2)),
      balance: Number((a.debit - a.credit).toFixed(2))
    })),
    entries
  });
});

app.post('/api/admin/accounting/journal', requireAdminPasskey, (req, res) => {
  const { entry_date, description, debit_account, credit_account, amount, currency } = req.body || {};
  const amt = Number(amount);
  if (!description || !debit_account || !credit_account || !Number.isFinite(amt) || amt <= 0) {
    return res.status(400).json({ error: 'Description, debit/credit accounts, and positive amount are required.' });
  }
  const dateStr = String(entry_date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const cur = String(currency || 'USD').toUpperCase();

  const ins = db.prepare(`
    INSERT INTO journal_entries (entry_date, description, account_name, entry_type, amount, currency, is_closing)
    VALUES (?, ?, ?, ?, ?, ?, 0)
  `);
  const tx = db.transaction(() => {
    ins.run(dateStr, String(description).trim(), String(debit_account).trim(), 'DEBIT', amt, cur);
    ins.run(dateStr, String(description).trim(), String(credit_account).trim(), 'CREDIT', amt, cur);
  });
  tx();

  res.status(201).json({ ok: true });
});

app.post('/api/admin/accounting/close-period', requireAdminPasskey, (req, res) => {
  const { closing_date, currency } = req.body || {};
  const closeDate = String(closing_date || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const curFilter = currency && String(currency).toUpperCase() !== 'ALL'
    ? String(currency).toUpperCase()
    : null;

  const whereCur = curFilter ? ' AND UPPER(currency) = ?' : '';
  const params = curFilter ? [curFilter] : [];

  const rows = db.prepare(`
    SELECT UPPER(currency) AS currency, account_name, entry_type, COALESCE(SUM(amount), 0) AS total
    FROM journal_entries
    WHERE account_name IN ('Sales Revenue', 'Discounts', 'Expenses')
    ${whereCur}
    GROUP BY UPPER(currency), account_name, entry_type
  `).all(...params);

  if (!rows.length) {
    return res.status(400).json({ error: 'No temporary account balances found to close.' });
  }

  const byCur = {};
  for (const r of rows) {
    const c = r.currency || 'USD';
    if (!byCur[c]) {
      byCur[c] = { revenueCr: 0, revenueDr: 0, discountsDr: 0, discountsCr: 0, expensesDr: 0, expensesCr: 0 };
    }
    const amt = Number(r.total || 0);
    if (r.account_name === 'Sales Revenue') {
      if (r.entry_type === 'CREDIT') byCur[c].revenueCr += amt;
      else byCur[c].revenueDr += amt;
    } else if (r.account_name === 'Discounts') {
      if (r.entry_type === 'DEBIT') byCur[c].discountsDr += amt;
      else byCur[c].discountsCr += amt;
    } else if (r.account_name === 'Expenses') {
      if (r.entry_type === 'DEBIT') byCur[c].expensesDr += amt;
      else byCur[c].expensesCr += amt;
    }
  }

  const ins = db.prepare(`
    INSERT INTO journal_entries (entry_date, description, account_name, entry_type, amount, currency, reference_order_id, is_closing)
    VALUES (?, ?, ?, ?, ?, ?, NULL, 1)
  `);

  let entriesCreated = 0;

  const tx = db.transaction(() => {
    for (const [c, b] of Object.entries(byCur)) {
      const netRevenue = Number((b.revenueCr - b.revenueDr).toFixed(2));
      const netDiscounts = Number((b.discountsDr - b.discountsCr).toFixed(2));
      const netExpenses = Number((b.expensesDr - b.expensesCr).toFixed(2));

      if (Math.abs(netRevenue) >= 0.01) {
        const desc = `Closing Entry (${closeDate}) - Sales Revenue`;
        if (netRevenue > 0) {
          ins.run(closeDate, desc, 'Sales Revenue', 'DEBIT', netRevenue, c);
          ins.run(closeDate, desc, 'Income Summary', 'CREDIT', netRevenue, c);
        } else {
          const absRev = Math.abs(netRevenue);
          ins.run(closeDate, desc, 'Sales Revenue', 'CREDIT', absRev, c);
          ins.run(closeDate, desc, 'Income Summary', 'DEBIT', absRev, c);
        }
        entriesCreated += 2;
      }

      if (Math.abs(netDiscounts) >= 0.01) {
        const desc = `Closing Entry (${closeDate}) - Discounts`;
        if (netDiscounts > 0) {
          ins.run(closeDate, desc, 'Discounts', 'CREDIT', netDiscounts, c);
          ins.run(closeDate, desc, 'Income Summary', 'DEBIT', netDiscounts, c);
        } else {
          const absDisc = Math.abs(netDiscounts);
          ins.run(closeDate, desc, 'Discounts', 'DEBIT', absDisc, c);
          ins.run(closeDate, desc, 'Income Summary', 'CREDIT', absDisc, c);
        }
        entriesCreated += 2;
      }

      if (Math.abs(netExpenses) >= 0.01) {
        const desc = `Closing Entry (${closeDate}) - Expenses`;
        if (netExpenses > 0) {
          ins.run(closeDate, desc, 'Expenses', 'CREDIT', netExpenses, c);
          ins.run(closeDate, desc, 'Income Summary', 'DEBIT', netExpenses, c);
        } else {
          const absExp = Math.abs(netExpenses);
          ins.run(closeDate, desc, 'Expenses', 'DEBIT', absExp, c);
          ins.run(closeDate, desc, 'Income Summary', 'CREDIT', absExp, c);
        }
        entriesCreated += 2;
      }

      const netIncome = Number((netRevenue - netDiscounts - netExpenses).toFixed(2));
      if (Math.abs(netIncome) >= 0.01) {
        const desc = `Closing Entry (${closeDate}) - Net Income to Retained Earnings`;
        if (netIncome > 0) {
          ins.run(closeDate, desc, 'Income Summary', 'DEBIT', netIncome, c);
          ins.run(closeDate, desc, 'Retained Earnings', 'CREDIT', netIncome, c);
        } else {
          const absLoss = Math.abs(netIncome);
          ins.run(closeDate, desc, 'Income Summary', 'CREDIT', absLoss, c);
          ins.run(closeDate, desc, 'Retained Earnings', 'DEBIT', absLoss, c);
        }
        entriesCreated += 2;
      }
    }
  });

  tx();
  res.status(201).json({ ok: true, closing_date: closeDate, entries_created: entriesCreated });
});

app.patch('/api/admin/orders/:id/tracking', requireAdminPasskey, (req, res) => {
  const orderId = Number(req.params.id);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    return res.status(400).json({ error: 'Invalid order ID.' });
  }

  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!order) return res.status(404).json({ error: 'Order not found.' });

  const {
    status,
    milestone,
    payment_status,
    location,
    note,
    carrier,
    tracking_number,
    estimated_delivery,
    exception_flag,
    exception_note
  } = req.body || {};

  const nextStatus = String(status || milestone || order.status || 'Pending').trim();
  const nextPaymentStatus = payment_status
    ? String(payment_status).trim().toUpperCase()
    : order.payment_status;
  const nextExceptionFlag = exception_flag !== undefined
    ? String(exception_flag).trim()
    : (order.exception_flag || '');
  const nextExceptionNote = exception_note !== undefined
    ? String(exception_note).trim()
    : (order.exception_note || '');

  db.prepare(`
    UPDATE orders
    SET payment_status = ?,
        exception_flag = ?,
        exception_note = ?,
        carrier = COALESCE(?, carrier),
        tracking_number = COALESCE(?, tracking_number),
        estimated_delivery = COALESCE(?, estimated_delivery)
    WHERE id = ?
  `).run(
    nextPaymentStatus,
    nextExceptionFlag,
    nextExceptionNote,
    carrier ? String(carrier).trim() : null,
    tracking_number ? String(tracking_number).trim() : null,
    estimated_delivery ? String(estimated_delivery).trim() : null,
    order.id
  );

  appendTrackingStep(
    order.id,
    nextStatus,
    location ? String(location).trim() : 'Istanbul International Hub, Turkey',
    note ? String(note).trim() : `Shipment status updated to ${nextStatus}.`
  );

  const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(order.id);
  if (String(updated.payment_status || '').toUpperCase() === 'PAID') {
    postOrderRevenueJournal(updated);
  }
  return res.json({
    ok: true,
    order: {
      ...updated,
      items: parseOrderItems(updated.items_json),
      tracking_history: parseTrackingHistory(updated)
    }
  });
});

app.patch('/api/admin/orders/:id/exception', requireAdminPasskey, (req, res) => {
  const orderId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
  if (!existing) return res.status(404).json({ error: 'Order not found.' });
  const exceptionFlag = String(req.body?.exception_flag || '').trim();
  const exceptionNote = String(req.body?.exception_note || '').trim();
  db.prepare('UPDATE orders SET exception_flag = ?, exception_note = ? WHERE id = ?').run(exceptionFlag, exceptionNote, orderId);
  res.json({ ok: true, id: orderId, exception_flag: exceptionFlag, exception_note: exceptionNote });
});

app.patch('/api/admin/products/:id/inventory', requireAdminPasskey, (req, res) => {
  const prodId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(prodId);
  if (!existing) return res.status(404).json({ error: 'Product not found.' });
  const stock = Math.max(0, Number(req.body?.stock ?? existing.stock ?? 0));
  const reorderPoint = Math.max(0, Number(req.body?.reorder_point ?? existing.reorder_point ?? 10));
  db.prepare('UPDATE products SET stock = ?, reorder_point = ? WHERE id = ?').run(stock, reorderPoint, prodId);
  return res.json({ ok: true, id: prodId, stock, reorder_point: reorderPoint });
});

app.patch('/api/admin/products/:id/variants', requireAdminPasskey, (req, res) => {
  const prodId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(prodId);
  if (!existing) return res.status(404).json({ error: 'Product not found.' });
  const variants = Array.isArray(req.body?.variants) ? req.body.variants : [];
  db.prepare('UPDATE products SET variants_json = ? WHERE id = ?').run(JSON.stringify(variants), prodId);
  return res.json({ ok: true, id: prodId, variants });
});

app.delete('/api/admin/:table/:id', requireAdminPasskey, (req, res) => {
  const allowedTables = ['orders', 'users', 'products', 'sourcing_requests', 'support_requests'];
  const table = String(req.params.table || '');
  const id = Number(req.params.id);
  if (!allowedTables.includes(table) || !id) return res.status(400).json({ error: 'Invalid table or ID.' });
  db.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
  res.json({ ok: true });
});

function writeEnvPasskey(filePath, passkey) {
  if (!fs.existsSync(filePath)) return;
  let envText = fs.readFileSync(filePath, 'utf8');
  if (/^ADMIN_PASSKEY=.*/m.test(envText)) envText = envText.replace(/^ADMIN_PASSKEY=.*/m, `ADMIN_PASSKEY=${passkey}`);
  else envText = `${envText.trimEnd()}\nADMIN_PASSKEY=${passkey}\n`;
  fs.writeFileSync(filePath, envText, 'utf8');
}

app.post('/api/admin/change-passkey', requireAdminPasskey, (req, res) => {
  const newPasskey = String((req.body && req.body.newPasskey) || '').trim();
  if (newPasskey.length < 6) return res.status(400).json({ error: 'Passkey must be at least 6 characters.' });
  ADMIN_PASSKEY = newPasskey;
  process.env.ADMIN_PASSKEY = newPasskey;
  writeEnvPasskey(serverEnvPath, newPasskey);
  writeEnvPasskey(rootEnvPath, newPasskey);
  res.json({ ok: true });
});

app.get('/track.html', (req, res) => {
  const candidates = [
    path.join(clientDir, 'track.html'),
    path.resolve(__dirname, 'client', 'track.html'),
    path.resolve(__dirname, '..', 'client', 'track.html'),
    path.join(publicDir, 'track.html')
  ];
  const found = candidates.find((p) => fs.existsSync(p));
  if (found) return res.sendFile(found);
  return res.status(404).send('track.html hin argamne.');
});

app.use((req, res) => {
  res.status(404).json({ error: `Cannot ${req.method} ${req.originalUrl}` });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  return res.status(500).json({ error: err?.message || 'Internal server error.' });
});

const server = app.listen(PORT, () => {
  console.log(`ALFAIZ server running on http://localhost:${PORT} (dataDir=${dataDir})`);
});

function shutdown() {
  server.close(() => {
    try { db.close(); } catch {}
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

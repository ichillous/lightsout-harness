// A small repo plus two edited files with deliberately made-up imports and calls ("planted"), mixed with
// real ones that must not be flagged. Used to measure the grounding checker: caught vs planted, false flags.
export const REPO = {
  'package.json': JSON.stringify({ name: 'shop', private: true, type: 'module', dependencies: { express: '^4.19.0' }, devDependencies: { vitest: '^2.0.0' } }, null, 2),
  'requirements.txt': 'requests==2.32.3\nfastapi==0.115.0\n',
  'src/orders/service.js': 'export function placeOrder(cart) {\n  return { id: 1, cart };\n}\nexport function cancelOrder(id) {\n  return id;\n}\nexport class OrderService {\n  total(o) {\n    return o.total;\n  }\n}\n',
  'src/orders/pricing.ts': 'export const taxRate = 0.07;\nexport function priceWithTax(x: number): number {\n  return x * (1 + taxRate);\n}\nexport interface Price {\n  amount: number;\n}\n',
  'src/util/index.js': 'export function slugify(s) {\n  return String(s).toLowerCase();\n}\nexport default function log(msg) {\n  return msg;\n}\n',
  'lib/inventory.py': 'def reserve_stock(sku, qty):\n    return qty\n\n\nclass Bin:\n    pass\n',
  'app/__init__.py': '',
  'app/models.py': 'class Item:\n    pass\n\n\ndef load_items():\n    return []\n'
};

export const EDITED_JS_PATH = 'src/api/checkout.js';
export const EDITED_JS = `import express from 'express';
import fs from 'node:fs';
import path from 'path';
import { placeOrder, OrderService } from '../orders/service.js';
import { priceWithTax, taxRate } from '../orders/pricing.js';
import * as util from '../util/index.js';
import log from '../util';
import { describe } from 'vitest';
import { refundOrder } from '../orders/service.js';
import { formatMoney } from '../util/money.js';
import Stripe from 'stripe-payments-pro';
import { z } from 'zod';
import { readFileSync } from 'node:fsx';
const { readFile } = require('node:fs/promises');

const router = express.Router();
const toCents = (x) => Math.round(x * 100);

function helper(cart, done) {
  done(cart);
  return cart.items.map((i) => i.price);
}

class Checkout {
  constructor(cart) {
    this.cart = cart;
  }
  submit(cart) {
    const svc = new OrderService();
    return svc.total(cart);
  }
}

export async function checkout(cart) {
  // validateCoupon(cart) in a comment is fine, and so is "notARealCall(" in a string.
  const total = priceWithTax(cart.total) + taxRate;
  const slug = util.slugify(cart.name);
  validateCart(cart);
  const order = placeOrder(cart);
  sendReceiptEmail(order);
  const title = util.toTitleCase(cart.name);
  const builder = new InvoiceBuilder(order);
  cancelOrder(order.id);
  setTimeout(() => log(slug), 0);
  const data = JSON.parse(fs.readFileSync(path.join('x', 'y'), 'utf8'));
  await Promise.all([readFile('a'), helper(cart, () => toCents(total))]);
  return { order, title, builder, data, router, Stripe, z, refundOrder, formatMoney, readFileSync, describe, c: new Checkout(cart).submit(cart) };
}
`;

export const EDITED_PY_PATH = 'app/api.py';
export const EDITED_PY = `import os
import json
import requests
from fastapi import FastAPI
from lib.inventory import reserve_stock, Bin
from . import models
from app.models import Item, load_items, save_items
from .billing import charge
import numpyx


def handler():
    return os.getcwd(), json.dumps({}), requests, FastAPI, reserve_stock, Bin, models, Item, load_items, save_items, charge, numpyx
`;

/** What was planted, by file: [kind, name]. Everything else in the two files is real and must not be flagged. */
export const PLANTED = [
  [EDITED_JS_PATH, 'missing-export', 'refundOrder'],
  [EDITED_JS_PATH, 'missing-file', '../util/money.js'],
  [EDITED_JS_PATH, 'missing-package', 'stripe-payments-pro'],
  [EDITED_JS_PATH, 'missing-package', 'zod'],
  [EDITED_JS_PATH, 'missing-package', 'node:fsx'],
  [EDITED_JS_PATH, 'undefined-call', 'validateCart'],
  [EDITED_JS_PATH, 'undefined-call', 'sendReceiptEmail'],
  [EDITED_JS_PATH, 'missing-export', 'toTitleCase'],
  [EDITED_JS_PATH, 'undefined-call', 'InvoiceBuilder'],
  [EDITED_JS_PATH, 'undefined-call', 'cancelOrder'],
  [EDITED_PY_PATH, 'missing-export', 'save_items'],
  [EDITED_PY_PATH, 'missing-file', '.billing'],
  [EDITED_PY_PATH, 'missing-package', 'numpyx']
];

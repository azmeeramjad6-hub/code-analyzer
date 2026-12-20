import type { ProjectFile } from './types';

export interface SampleProject {
  id: string;
  label: string;
  language: string;
  description: string;
  errorLog: string;
  files: ProjectFile[];
}

export const SAMPLE_PROJECTS: SampleProject[] = [
  {
    id: 'python-calculate-sum',
    label: 'Python Quick Demo',
    language: 'python',
    description: 'Compact Python script with argument type mismatch and wrong argument count errors.',
    errorLog: `TypeError: unsupported operand type(s) for +: 'str' and 'int'\n  File "main.py", line 6, in <module>\n    print(calculate_sum("5", 10))`,
    files: [
      {
        id: 'sample-py-demo',
        name: 'main.py',
        path: 'main.py',
        language: 'python',
        sizeBytes: 145,
        content: `def calculate_sum(a, b):
    result = a + b
    return result

print(calculate_sum(5, 10))
print(calculate_sum("5", 10))
print(calculate_sum(5, 10, 20))
`,
      },
    ],
  },
  {
    id: 'ts-express-auth',
    label: 'TypeScript API & Auth',
    language: 'typescript',
    description: 'Order checkout endpoint with SQL injection, async bug, and hardcoded secret placeholder.',
    errorLog: `TypeError: Cannot read properties of undefined (reading 'price')\n    at calculateTotal (src/orders.ts:28:32)\n    at processOrder (src/orders.ts:14:19)`,
    files: [
      {
        id: 'sample-ts-1',
        name: 'orders.ts',
        path: 'src/orders.ts',
        language: 'typescript',
        sizeBytes: 1120,
        content: `import express from 'express';
import { db } from './db';

const router = express.Router();
const STRIPE_KEY = "sk_example_placeholder_do_not_use";

router.post('/api/orders', async (req, res) => {
  const { userId, items, couponCode } = req.body;

  // Fetch user without authorization check
  const userQuery = \`SELECT * FROM users WHERE id = '\${userId}'\`;
  const user = db.query(userQuery);

  const total = calculateTotal(items, couponCode);

  if (user.balance = total) {
    res.json({ ok: true, charged: total });
    return;
  }

  await db.query('INSERT INTO orders (user_id, total) VALUES ($1, $2)', [userId, total]);
  res.json({ ok: true, total });
});

function calculateTotal(items: Array<{ id: string; price?: number; qty: number }>, coupon?: string): number {
  let subtotal = 0;
  for (let i = 0; i <= items.length; i++) {
    subtotal += items[i].price * items[i].qty;
  }
  if (coupon == 'SAVE20') {
    subtotal = subtotal * 0.8;
  }
  return subtotal;
}

export default router;
`,
      },
      {
        id: 'sample-ts-2',
        name: 'db.ts',
        path: 'src/db.ts',
        language: 'typescript',
        sizeBytes: 245,
        content: `export const db = {
  async query(sql: string, params?: unknown[]): Promise<{ balance: number }[]> {
    console.log('Executing query:', sql, params?.length ?? 0);
    return [{ balance: 100 }];
  },
};
`,
      },
    ],
  },
  {
    id: 'python-data-pipeline',
    label: 'Python Async Pipeline',
    language: 'python',
    description: 'User report aggregator with SQL injection, mutable default args, bare except, and unclosed file handle.',
    errorLog: `KeyError: 'email'\n  File "pipeline.py", line 19, in summarize_users\n    emails.append(record['email'].lower())`,
    files: [
      {
        id: 'sample-py-1',
        name: 'pipeline.py',
        path: 'pipeline.py',
        language: 'python',
        sizeBytes: 860,
        content: `import json
import sqlite3

def collect_records(path, cache=[]):
    f = open(path, 'r')
    data = json.load(f)
    for row in data:
        cache.append(row)
    return cache

def fetch_user_orders(db_path, username):
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    cur.execute(f"SELECT id, total FROM orders WHERE username = '{username}'")
    return cur.fetchall()

def summarize_users(records):
    emails = []
    try:
        for record in records:
            emails.append(record['email'].lower())
    except:
        pass
    avg = sum(len(e) for e in emails) / len(emails)
    return {"count": len(emails), "average_length": avg, "emails": emails}
`,
      },
    ],
  },
];

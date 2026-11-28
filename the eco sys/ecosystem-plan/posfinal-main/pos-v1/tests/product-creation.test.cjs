const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const initSqlJs = require('../lib/sql-wasm.js');

async function setup() {
    const SQL = await initSqlJs({ locateFile: file => path.join(__dirname, '../lib', file) });
    const db = new SQL.Database();
    db.run(`CREATE TABLE products (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL,
        type TEXT, price REAL, cost REAL, icon TEXT, barcode TEXT UNIQUE,
        stock REAL, unit TEXT, hourlyEnabled INTEGER, firstHourRate REAL,
        additionalHourRate REAL, serviceDuration INTEGER, description TEXT,
        createdAt INTEGER, updatedAt INTEGER, synced INTEGER, grabioProductId TEXT
    )`);
    const alerts = [];
    const context = {
        db, window: {}, document: { readyState: 'loading', addEventListener() {} },
        console: { log() {}, error() {}, warn() {} },
        alert: message => alerts.push(message),
        saveDatabase: async () => {},
        runQuery(sql, params = []) {
            const statement = db.prepare(sql);
            statement.bind(params);
            const rows = [];
            while (statement.step()) rows.push(statement.getAsObject());
            statement.free();
            return rows;
        },
        async runExec(sql, params = []) {
            db.run(sql, params);
            if (sql.trim().toUpperCase().startsWith('INSERT')) {
                return db.exec('SELECT last_insert_rowid()')[0].values[0][0];
            }
            return null;
        },
    };
    vm.createContext(context);
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../js/product-management.js'), 'utf8'), context);
    return { db, context, alerts };
}

test('new product IDs remain unique after deletion and concurrent reservations', async () => {
    const { db, context } = await setup();
    db.run("INSERT INTO products (id, name, category) VALUES (20, 'existing', 'test')");
    const ids = await Promise.all([context.reserveNewProductId(), context.reserveNewProductId()]);
    assert.deepEqual(ids, [21, 22]);
    db.run('DELETE FROM products WHERE id = 20');
    assert.equal(await context.reserveNewProductId(), 23);
    db.close();
});

test('create never replaces a product with the same ID or barcode', async () => {
    const { db, context, alerts } = await setup();
    db.run("INSERT INTO products (id, name, category, barcode) VALUES (20, 'existing', 'test', 'barcode')");
    const product = { id: 20, name: 'new', category: 'test', price: 1, barcode: 'other', grabioProductId: 'local-new' };
    assert.equal(await context.saveProductToDB(product, { create: true }), false);
    assert.equal(await context.saveProductToDB({ ...product, id: 21, barcode: 'barcode' }, { create: true }), false);
    assert.equal(context.runQuery('SELECT name FROM products WHERE id = 20')[0].name, 'existing');
    assert.equal(context.runQuery('SELECT COUNT(*) AS count FROM products')[0].count, 1);
    assert.equal(alerts.length, 2);
    db.close();
});

// Only the dedicated browser test database. These scheduling scenarios assume Sales confirmed the maximum.
exports.confirmBulkFixture = async (json, command) => {
  if (process.env.BROWSER_ALLOW_REPLACE !== '1') throw Error('Disposable browser database required');
  const first = await json('/api/data');
  const orders = [...first.items];
  for (let page = 2; orders.length < first.total; page++) {
    const next = await json('/api/data?page=' + page);
    if (!next.items.length) throw Error('Missing test order page');
    orders.push(...next.items);
  }
  for (const row of orders.filter(o => o.orderContext?.actualMt === null)) {
    const order = await json('/api/data/' + row.id);
    const { revision } = await json('/api/workspace');
    await command({
      type: 'data.editOrder', sourceOrderId: order.id, version: order.version, revision,
      sold: order.soldToParty, ship: order.shipToParty, notes: order.manualNotes,
      issueDate: order.deliveryDate, actualMt: order.quantity, confirmed: true,
      reason: 'Fictional Sales confirmation for the scheduling test',
    });
  }
};

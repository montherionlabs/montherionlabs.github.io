// Shopify orders vs GA4 purchases: page logic. The comparison itself is in order-audit-core.js. Each file is read with
// File.text() and parsed at once; the page keeps only the parsed records (no emails, names or addresses), never the
// original CSV, and nothing is uploaded or stored. r5 (2-oct-2026) after Codex r1, r2 and r3 (cobros/codex_guia8.md, codex_guia8_r2.md,
// codex_guia8_r3.md) and the independent review (cobros/claude_revisor_guia8_r2.md).
import {readShopifyOrders, readGa4Transactions, auditOrders, resultCsv, tolerance} from './order-audit-core.js';

const L = document.documentElement.lang === 'es' ? 'es' : 'en';
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_ROWS = 200;
const PRIVACY = L === 'es' ? '../privacy.html#es-comparacion' : '../privacy.html#order-comparison';

const TEXT = {
  en: {
    empty: 'Load both files (or the example) to see the comparison here.',
    needOther: (which) => `Now load the ${which}.`,
    shopifyName: 'Shopify orders', ga4Name: 'GA4 export',
    loaded: (name, n) => `${name}: ${n}`,
    tooBig: 'This file is larger than 50 MB. Export a shorter date range.',
    errors: {
      empty: 'The Shopify file is empty.',
      malformed_csv: 'The file has invalid CSV quoting. Export it again without editing it.',
      not_shopify: 'This doesn’t look like a Shopify orders export: it needs the Name and Total columns.',
      inconsistent_columns: (d) => `Row ${d.row} below the header of the ${d.file === 'ga4' ? 'GA4' : 'Shopify'} file has a different number of columns than the header. Export it again without editing it.`,
      invalid_amount: (d) => (d.order ? `Order ${d.order} has an amount in ${d.column} that isn’t a plain number.` : `Row ${d.row} below the header of the GA4 file has a revenue value that is empty or isn’t a plain number.`) + ' This tool accepts plain amounts like 1234.50, with up to 9 decimals and below 1,000,000,000,000,000.',
      no_transaction_id: 'This doesn’t look like a GA4 export with transaction IDs: add the Transaction ID dimension.',
      no_purchases_column: 'The GA4 file needs the Ecommerce purchases metric (event count or other metrics are not accepted).',
      extra_columns: 'The GA4 file has additional dimensions, metrics or segments. Export only Transaction ID, Ecommerce purchases and Purchase revenue.',
      repeated_id_rows: (d) => `The transaction ID ${d.id} appears in more than one row. Export one row per transaction ID, without other dimensions.`,
      invalid_purchases: (d) => `Row ${d.row} below the header of the GA4 file has a purchase count that isn’t a whole number of zero or more.`,
      numeric_overflow: 'The file values produce a total outside the supported numeric range. The comparison was not completed.',
      read_failed: 'This file could not be read. Select it again or export a new copy.',
    },
    warnings: {
      no_id_column: 'The Shopify file has no Id column, so only order names can be matched.',
      no_date_column: 'The Shopify file has no Created at column, so dates can’t be checked.',
      no_revenue_column: 'The GA4 file has no Purchase revenue column, so amounts can’t be compared.',
      no_currency_column: 'The Shopify file has no Currency column, so amounts can’t be compared.',
      no_financialStatus_column: 'The Shopify file has no Financial Status column, so refunded orders can’t be identified and amounts stay pending.',
      no_cancelledAt_column: 'The Shopify file has no Canceled at column, so canceled orders can’t be left out.',
      no_refunded_column: 'The Shopify file has no Refunded Amount column, so amounts stay pending.',
      no_source_column: 'The Shopify file has no Source column, so orders can’t be selected by source.',
      rows_without_name: 'Some rows of the Shopify file have no order name and were left out.',
      no_ga4_transactions: 'The GA4 file has no transaction rows for this period.',
      ga4_totals_mismatch: 'The rows of the GA4 file don’t add up to its totals row, so the comparison stays pending. Check the exploration’s date range, filters and rows, and export it again.',
    },
    settingsH: 'Before comparing',
    scopeL: 'I have checked that both exports cover the intended period with aligned time zones, reviewed the GA4 export’s coverage, and selected the orders this implementation is expected to measure, including payment status and test orders.',
    sourcesL: 'Orders to compare (source):', cancelledL: 'Leave out canceled orders',
    currencyL: 'GA4 property reporting currency:', basisL: 'Shopify amount to compare with GA4 revenue:',
    notSelected: 'Not selected (amounts are not compared)', otherCurrency: 'Another currency (amounts are not compared)',
    csvContext: {status: 'Status', settings: 'Settings', sources: 'sources', cancelled: 'canceled left out', yes: 'yes', no: 'no',
      currency: 'GA4 currency', basis: 'amount basis', tolerance: 'tolerance', range: 'GA4 range', none: 'not selected',
      unknown: 'unknown', pending: 'Pending check', scope: 'scope confirmed'},
    basisNames: {subtotal: 'Shopify subtotal', total: 'Shopify total', total_without_shipping_tax: 'Shopify total without shipping and taxes'},
    toleranceNote: (c) => `An amount counts as a difference only if it differs by more than ${tolerance(c)} ${c} (half of the currency’s smallest unit); smaller differences are within this tolerance.`,
    status: {
      insufficient: 'Insufficient data to complete the comparison with these files and settings. Review the warnings and record groups.',
      partial: 'Partial result: some checks could not be completed with these files or settings. Review the warnings and record groups.',
      complete: 'Comparison completed with these files and settings.',
    },
    summary: (c) => `Eligible orders: ${c.eligible} (left out: ${c.excluded}) · GA4 transaction IDs: ${c.ga4Ids} · matched once: ${c.matched} · `
      + `without a matched GA4 purchase: ${c.missing} · more than one purchase: ${c.duplicates} · GA4 IDs without a matched order: ${c.onlyInGa4} · `
      + `unresolved: ${c.ambiguous}`,
    allGood: 'No discrepancies were found among the eligible orders and checks completed with these files. This does not establish complete GA4 tracking.',
    patternsH: 'What to look at', patternsNote: 'These are observations from your files. They point to where to look; they don’t prove the cause.',
    groups: {
      missing: 'Shopify orders without a matched GA4 purchase in this export',
      duplicates: 'More than one purchase for the same order',
      amountDiffs: 'Amounts requiring review',
      notComparable: 'Amounts not compared',
      onlyInGa4: 'GA4 IDs without a matched order in this Shopify export',
      ambiguous: 'Unresolved: the ID matches more than one order',
      unresolvedLinks: 'GA4 purchases linked to unresolved orders',
      zeroPurchases: 'GA4 IDs observed without purchases in the period',
      matchedExcluded: 'GA4 purchases for orders left out of the comparison',
      conflicts: 'Orders whose rows disagree (left out)',
      notSet: 'GA4 purchases without a transaction ID', aggregated: 'GA4 purchases grouped into (other)',
      unidentifiable: 'GA4 rows without an ID', excluded: 'Orders left out of the comparison',
    },
    reasons: {source: 'source not selected', cancelled: 'canceled', outside_range: 'outside the GA4 date range',
      no_date: 'no date', currency: 'different currency', refund: 'refunded or refunds unknown', missing_fields: 'amount fields missing',
      conflict: 'rows disagree in the Shopify file'},
    cols: {order: 'Order', created: 'Created', total: 'Total', subtotal: 'Subtotal', currency: 'Currency', source: 'Source',
      payment: 'Payment', status: 'Status', ids: 'GA4 transaction IDs', purchases: 'Purchases', revenue: 'GA4 revenue',
      expected: 'Expected', id: 'Transaction ID', candidates: 'Candidate orders', reason: 'Reason', rows: 'Rows',
      key: 'Value', count: 'Orders', missingCount: 'Without a matched purchase'},
    byH: {source: 'Without a matched purchase, by source', payment: 'Without a matched purchase, by payment method'},
    more: (n) => `Showing the first ${MAX_ROWS} of ${n}. Download the CSV for all of them.`,
    download: 'Download the list (CSV)', clear: 'Clear data',
    csv: {col_group: 'Group', col_reason: 'Reason', col_order: 'Order', col_ga4_ids: 'GA4 transaction IDs',
      col_candidates: 'Candidate orders', col_purchases: 'Purchases', col_revenue: 'GA4 revenue', col_expected: 'Expected',
      col_total: 'Shopify total', col_subtotal: 'Shopify subtotal', col_currency: 'Currency', col_basis: 'Amount basis',
      col_date: 'Created', col_source: 'Source', col_payment: 'Payment'},
    signals: {
      recent_data: (s) => `The GA4 export ends on ${s.end}. GA4 can take 24–48 hours to process data, so recent purchases may still be missing. Compare a range that ended at least two days ago.`,
      unknown_range: () => 'The GA4 file doesn’t state its date range, so orders can’t be limited to it. Use the same period in both exports.',
      orders_outside_range: (s) => `${s.count === 1 ? '1 order was' : `${s.count} orders were`} created outside the GA4 date range (${s.range.start} to ${s.range.end}) and left out.`,
      missing_at_range_edges: (s) => `${s.count === 1 ? '1 order' : `${s.count} orders`} without a matched purchase ${s.count === 1 ? 'is' : 'are'} on the first or last day of the range. If the store and the GA4 property use different time zones, they may fall on another day in GA4.`,
      missing_by_source: (s) => `${s.missing} of ${s.orders} orders with source “${s.key}” have no matched GA4 purchase. Check how orders from that source are meant to be measured.`,
      missing_by_payment: (s) => `${s.missing} of ${s.orders} orders paid with “${s.key}” have no matched GA4 purchase. Test that payment path end to end: does the buyer reach the order confirmation page, and is the purchase sent?`,
      missing_since_date: (s) => `From ${s.date}, ${s.after.m} of ${s.after.o} orders have no matched purchase (before: ${s.before.m} of ${s.before.o}). Check what changed around that date: theme, apps, tags or checkout.`,
      several_ids_per_order: (s) => `${s.count === 1 ? '1 order is' : `${s.count} orders are`} associated with several transaction IDs in this export (formats: ${s.formats.join(', ')}). Check the ID mapping and sending paths; this does not identify the cause.`,
      repeated_transaction_id: (s) => `${s.count === 1 ? '1 order has' : `${s.count} orders have`} more than one purchase with the same transaction ID in the report.`,
      mixed_id_formats: () => 'This export contains several ID formats. Check whether the integrations or identifier conventions differ.',
      purchases_without_id: (s) => `${s.purchases === 1 ? '1 GA4 purchase has' : `${s.purchases} GA4 purchases have`} no transaction ID “(not set)” and can’t be matched.`,
      aggregated_rows: (s) => `${s.purchases === 1 ? '1 GA4 purchase is' : `${s.purchases} GA4 purchases are`} grouped into “(other)”, so ${s.purchases === 1 ? 'it' : 'they'} can’t be matched. Check the report’s data-quality indicator.`,
      rows_without_id: (s) => `${s.rows === 1 ? '1 row' : `${s.rows} rows`} of the GA4 file ${s.rows === 1 ? 'has' : 'have'} no transaction ID (for example a totals row) and ${s.rows === 1 ? 'was' : 'were'} not matched.`,
      ambiguous_ids: (s) => `${s.count === 1 ? '1 GA4 ID matches' : `${s.count} GA4 IDs match`} more than one order; those orders are left unresolved.`,
      conflicting_order_rows: (s) => `${s.count === 1 ? '1 order has' : `${s.count} orders have`} rows with different order-level values in the Shopify file and ${s.count === 1 ? 'was' : 'were'} left out.`,
      ids_without_purchases: (s) => `${s.count === 1 ? '1 GA4 ID appears' : `${s.count} GA4 IDs appear`} with zero purchases in the period (for example refund activity); ${s.count === 1 ? 'it is' : 'they are'} not counted as purchases.`,
      matches_excluded_orders: (s) => `${s.count} matched records are linked to orders left out of the comparison.`,
      amounts_not_compared: (s) => `Amounts were not compared: select the GA4 reporting currency and the Shopify amount to compare.${s.fits.length ? ` As an arithmetic observation only, GA4 revenue is within this tolerance of the ${s.fits.map(([k, n]) => `${TEXT.en.basisNames[k]} in ${n} of ${s.observable}`).join(', ')} matched orders.` : ''}`,
      amounts_not_comparable: (s) => `${s.count === 1 ? '1 order' : `${s.count} orders`} could not be compared on amount (different currency, refunds or missing fields).`,
      several_currencies: (s) => `The Shopify file lists several store base currencies (${s.currencies.join(', ')}). Only orders whose base currency is the selected GA4 reporting currency are compared on amount.`,
    },
    formats: {name: 'order name', number: 'number without #', id: 'order ID', gid: 'GraphQL ID'},
    exampleNote: 'Fictional example. These patterns were constructed to demonstrate the tool and do not represent a real store or establish causes.',
    interestH: 'Would a monthly comparison help?',
    interestP: 'Would an automatic monthly comparison be useful at an indicative price of US$19/month plus applicable taxes? This service is not available yet. Email us to say whether you completed a comparison with your own files and whether you would pay that price. This is an expression of interest, not an order or subscription. The link attaches no files or results; your email app opens and you decide what to send.',
    interestLink: 'Share feedback by email', interestPrivacy: 'How we handle these emails',
    interestSubject: 'Order audit: automatic monthly comparison',
    statusCancelled: 'canceled',
  },
  es: {
    empty: 'Carga los dos archivos (o el ejemplo) para ver aquí la comparación.',
    needOther: (which) => `Ahora carga la ${which}.`,
    shopifyName: 'exportación de pedidos de Shopify', ga4Name: 'exportación de GA4',
    loaded: (name, n) => `${name[0].toUpperCase()}${name.slice(1)}: ${n}`,
    tooBig: 'El archivo pesa más de 50 MB. Exporta un intervalo de fechas más corto.',
    errors: {
      empty: 'El archivo de Shopify está vacío.',
      malformed_csv: 'El archivo contiene comillas con una estructura CSV inválida. Expórtalo de nuevo sin editarlo.',
      not_shopify: 'No parece una exportación de pedidos de Shopify: necesita las columnas Name y Total.',
      inconsistent_columns: (d) => `La fila ${d.row} bajo la cabecera del archivo de ${d.file === 'ga4' ? 'GA4' : 'Shopify'} tiene un número de columnas distinto del de la cabecera. Expórtalo de nuevo sin editarlo.`,
      invalid_amount: (d) => (d.order ? `El pedido ${d.order} tiene en ${d.column} un importe que no es un número simple.` : `La fila ${d.row} bajo la cabecera del archivo de GA4 tiene unos ingresos vacíos o que no son un número simple.`) + ' Esta herramienta solo acepta importes simples como 1234.50, con hasta 9 decimales y por debajo de 1.000.000.000.000.000.',
      no_transaction_id: 'No parece una exportación de GA4 con IDs de transacción: añade la dimensión ID de transacción.',
      no_purchases_column: 'El archivo de GA4 necesita la métrica Compras en comercio electrónico (no se aceptan el número de eventos ni otras métricas).',
      extra_columns: 'El archivo de GA4 tiene dimensiones, métricas o segmentos adicionales. Exporta solo ID de transacción, Compras en comercio electrónico e Ingresos derivados de las compras.',
      repeated_id_rows: (d) => `El ID de transacción ${d.id} aparece en más de una fila. Exporta una fila por ID de transacción, sin otras dimensiones.`,
      invalid_purchases: (d) => `La fila ${d.row} bajo la cabecera del archivo de GA4 tiene un número de compras que no es un entero igual o mayor que cero.`,
      numeric_overflow: 'Los valores de los archivos producen un total fuera del intervalo numérico admitido. No se completó la comparación.',
      read_failed: 'No se pudo leer este archivo. Selecciónalo de nuevo o exporta otra copia.',
    },
    warnings: {
      no_id_column: 'El archivo de Shopify no tiene la columna Id, así que solo se pueden emparejar los nombres de pedido.',
      no_date_column: 'El archivo de Shopify no tiene la columna Created at, así que no se pueden revisar las fechas.',
      no_revenue_column: 'El archivo de GA4 no tiene la columna Ingresos derivados de las compras, así que no se pueden comparar los importes.',
      no_currency_column: 'El archivo de Shopify no tiene la columna Currency, así que no se pueden comparar los importes.',
      no_financialStatus_column: 'El archivo de Shopify no tiene la columna Financial Status, así que no se pueden identificar los pedidos reembolsados y los importes quedan pendientes.',
      no_cancelledAt_column: 'El archivo de Shopify no tiene la columna Canceled at, así que no se pueden dejar fuera los pedidos cancelados.',
      no_refunded_column: 'El archivo de Shopify no tiene la columna Refunded Amount, así que los importes quedan pendientes.',
      no_source_column: 'El archivo de Shopify no tiene la columna Source, así que no se pueden seleccionar los pedidos por origen.',
      rows_without_name: 'Algunas filas del archivo de Shopify no tienen nombre de pedido y se dejaron fuera.',
      no_ga4_transactions: 'El archivo de GA4 no tiene filas de transacciones en este período.',
      ga4_totals_mismatch: 'Las filas del archivo de GA4 no suman lo que indica su fila de totales, así que la comparación queda pendiente. Revisa el intervalo, los filtros y las filas de la exploración y vuelve a exportarla.',
    },
    settingsH: 'Antes de comparar',
    scopeL: 'He comprobado que ambas exportaciones cubren el período previsto con zonas horarias alineadas, revisado la cobertura de la exportación de GA4 y seleccionado los pedidos que debe medir esta implementación, incluidos el estado del pago y los pedidos de prueba.',
    sourcesL: 'Pedidos que se comparan (origen):', cancelledL: 'Dejar fuera los pedidos cancelados',
    currencyL: 'Moneda de informes de la propiedad de GA4:', basisL: 'Importe de Shopify que se compara con los ingresos de GA4:',
    notSelected: 'Sin seleccionar (no se comparan importes)', otherCurrency: 'Otra moneda (no se comparan importes)',
    csvContext: {status: 'Estado', settings: 'Ajustes', sources: 'orígenes', cancelled: 'cancelados fuera', yes: 'sí', no: 'no',
      currency: 'moneda de GA4', basis: 'base de importe', tolerance: 'tolerancia', range: 'intervalo de GA4', none: 'sin seleccionar',
      unknown: 'desconocido', pending: 'Comprobación pendiente', scope: 'alcance confirmado'},
    basisNames: {subtotal: 'subtotal de Shopify', total: 'total de Shopify', total_without_shipping_tax: 'total de Shopify sin envío ni impuestos'},
    toleranceNote: (c) => `Un importe cuenta como diferencia solo si difiere en más de ${tolerance(c)} ${c} (la mitad de la unidad más pequeña de la moneda); las diferencias menores quedan dentro de esta tolerancia.`,
    status: {
      insufficient: 'Datos insuficientes para completar la comparación con estos archivos y ajustes. Revisa los avisos y los grupos de registros.',
      partial: 'Resultado parcial: algunas comprobaciones no se pudieron completar con estos archivos o ajustes. Revisa los avisos y los grupos de registros.',
      complete: 'Comparación completada con estos archivos y ajustes.',
    },
    summary: (c) => `Pedidos elegibles: ${c.eligible} (fuera: ${c.excluded}) · IDs de transacción de GA4: ${c.ga4Ids} · emparejados una vez: ${c.matched} · `
      + `sin compra de GA4 emparejada: ${c.missing} · con más de una compra: ${c.duplicates} · IDs de GA4 sin pedido emparejado: ${c.onlyInGa4} · `
      + `sin resolver: ${c.ambiguous}`,
    allGood: 'No se encontraron discrepancias entre los pedidos elegibles y las comprobaciones completadas con estos archivos. Esto no demuestra que el tracking de GA4 esté completo.',
    patternsH: 'Qué revisar', patternsNote: 'Son observaciones sobre tus archivos. Indican dónde mirar; no demuestran la causa.',
    groups: {
      missing: 'Pedidos de Shopify sin compra de GA4 emparejada en esta exportación',
      duplicates: 'Más de una compra para el mismo pedido',
      amountDiffs: 'Importes que requieren revisión',
      notComparable: 'Importes no comparados',
      onlyInGa4: 'IDs de GA4 sin pedido emparejado en esta exportación de Shopify',
      ambiguous: 'Sin resolver: el ID coincide con más de un pedido',
      unresolvedLinks: 'Compras de GA4 vinculadas a pedidos sin resolver',
      zeroPurchases: 'IDs de GA4 observados sin compras en el período',
      matchedExcluded: 'Compras de GA4 de pedidos que quedaron fuera de la comparación',
      conflicts: 'Pedidos cuyas filas no coinciden (fuera)',
      notSet: 'Compras de GA4 sin ID de transacción', aggregated: 'Compras de GA4 agrupadas en (other)',
      unidentifiable: 'Filas de GA4 sin ID', excluded: 'Pedidos fuera de la comparación',
    },
    reasons: {source: 'origen no seleccionado', cancelled: 'cancelado', outside_range: 'fuera del intervalo de GA4',
      no_date: 'sin fecha', currency: 'otra moneda', refund: 'reembolsado o reembolsos desconocidos', missing_fields: 'faltan campos de importe',
      conflict: 'filas que no coinciden en el archivo de Shopify'},
    cols: {order: 'Pedido', created: 'Creado', total: 'Total', subtotal: 'Subtotal', currency: 'Moneda', source: 'Origen',
      payment: 'Pago', status: 'Estado', ids: 'IDs de transacción de GA4', purchases: 'Compras', revenue: 'Ingresos en GA4',
      expected: 'Esperado', id: 'ID de transacción', candidates: 'Pedidos candidatos', reason: 'Motivo', rows: 'Filas',
      key: 'Valor', count: 'Pedidos', missingCount: 'Sin compra emparejada'},
    byH: {source: 'Sin compra emparejada, por origen', payment: 'Sin compra emparejada, por método de pago'},
    more: (n) => `Se muestran los primeros ${MAX_ROWS} de ${n}. Descarga el CSV para verlos todos.`,
    download: 'Descargar la lista (CSV)', clear: 'Borrar datos',
    csv: {col_group: 'Grupo', col_reason: 'Motivo', col_order: 'Pedido', col_ga4_ids: 'IDs de transacción de GA4',
      col_candidates: 'Pedidos candidatos', col_purchases: 'Compras', col_revenue: 'Ingresos en GA4', col_expected: 'Esperado',
      col_total: 'Total en Shopify', col_subtotal: 'Subtotal en Shopify', col_currency: 'Moneda', col_basis: 'Base de importe',
      col_date: 'Creado', col_source: 'Origen', col_payment: 'Pago'},
    signals: {
      recent_data: (s) => `La exportación de GA4 termina el ${s.end}. GA4 puede tardar entre 24 y 48 horas en procesar los datos, así que pueden faltar compras recientes. Compara un intervalo que haya terminado hace al menos dos días.`,
      unknown_range: () => 'El archivo de GA4 no indica su intervalo de fechas, así que no se pueden limitar los pedidos a él. Usa el mismo período en las dos exportaciones.',
      orders_outside_range: (s) => `${s.count === 1 ? '1 pedido se creó' : `${s.count} pedidos se crearon`} fuera del intervalo de GA4 (${s.range.start} a ${s.range.end}) y ${s.count === 1 ? 'quedó' : 'quedaron'} fuera.`,
      missing_at_range_edges: (s) => `${s.count === 1 ? '1 pedido' : `${s.count} pedidos`} sin compra emparejada ${s.count === 1 ? 'es' : 'son'} del primer o del último día del intervalo. Si la tienda y la propiedad de GA4 usan zonas horarias distintas, en GA4 pueden caer en otro día.`,
      missing_by_source: (s) => `${s.missing} de ${s.orders} pedidos con origen “${s.key}” no tienen compra de GA4 emparejada. Revisa cómo se supone que se miden los pedidos de ese origen.`,
      missing_by_payment: (s) => `${s.missing} de ${s.orders} pedidos pagados con “${s.key}” no tienen compra de GA4 emparejada. Prueba ese camino de pago de principio a fin: ¿llega el comprador a la página de confirmación del pedido y se envía la compra?`,
      missing_since_date: (s) => `Desde el ${s.date}, ${s.after.m} de ${s.after.o} pedidos no tienen compra emparejada (antes: ${s.before.m} de ${s.before.o}). Revisa qué cambió en torno a esa fecha: tema, apps, etiquetas o checkout.`,
      several_ids_per_order: (s) => `${s.count === 1 ? '1 pedido está asociado' : `${s.count} pedidos están asociados`} a varios IDs de transacción en esta exportación (formatos: ${s.formats.join(', ')}). Revisa la correspondencia de IDs y las vías de envío; esto no identifica la causa.`,
      repeated_transaction_id: (s) => `${s.count === 1 ? '1 pedido tiene' : `${s.count} pedidos tienen`} más de una compra con el mismo ID de transacción en el informe.`,
      mixed_id_formats: () => 'Esta exportación contiene varios formatos de ID. Comprueba si difieren las integraciones o las convenciones de los identificadores.',
      purchases_without_id: (s) => `${s.purchases === 1 ? '1 compra de GA4 no tiene' : `${s.purchases} compras de GA4 no tienen`} ID de transacción “(not set)” y no se pueden emparejar.`,
      aggregated_rows: (s) => `${s.purchases === 1 ? '1 compra de GA4 está agrupada' : `${s.purchases} compras de GA4 están agrupadas`} en “(other)”, así que no se pueden emparejar. Revisa el indicador de calidad de los datos del informe.`,
      rows_without_id: (s) => `${s.rows === 1 ? '1 fila' : `${s.rows} filas`} del archivo de GA4 no ${s.rows === 1 ? 'tiene' : 'tienen'} ID de transacción (por ejemplo, una fila de totales) y no se ${s.rows === 1 ? 'emparejó' : 'emparejaron'}.`,
      ambiguous_ids: (s) => `${s.count === 1 ? '1 ID de GA4 coincide' : `${s.count} IDs de GA4 coinciden`} con más de un pedido; esos pedidos quedan sin resolver.`,
      conflicting_order_rows: (s) => `${s.count === 1 ? '1 pedido tiene' : `${s.count} pedidos tienen`} filas con valores distintos a nivel de pedido en el archivo de Shopify y ${s.count === 1 ? 'quedó' : 'quedaron'} fuera.`,
      ids_without_purchases: (s) => `${s.count === 1 ? '1 ID de GA4 aparece' : `${s.count} IDs de GA4 aparecen`} con cero compras en el período (por ejemplo, por actividad de reembolso); no se cuentan como compras.`,
      matches_excluded_orders: (s) => `${s.count} registros emparejados están vinculados a pedidos que quedaron fuera de la comparación.`,
      amounts_not_compared: (s) => `No se compararon los importes: selecciona la moneda de informes de GA4 y el importe de Shopify que se compara.${s.fits.length ? ` Solo como observación aritmética, los ingresos de GA4 quedan dentro de esta tolerancia respecto del ${s.fits.map(([k, n]) => `${TEXT.es.basisNames[k]} en ${n} de ${s.observable}`).join(', ')} pedidos emparejados.` : ''}`,
      amounts_not_comparable: (s) => `${s.count === 1 ? '1 pedido no se pudo' : `${s.count} pedidos no se pudieron`} comparar por importe (otra moneda, reembolsos o campos que faltan).`,
      several_currencies: (s) => `El archivo de Shopify incluye varias monedas base de la tienda (${s.currencies.join(', ')}). Solo se comparan por importe los pedidos cuya moneda base es la moneda de informes de GA4 seleccionada.`,
    },
    formats: {name: 'nombre del pedido', number: 'número sin #', id: 'ID del pedido', gid: 'ID de GraphQL'},
    exampleNote: 'Ejemplo ficticio. Estos patrones se construyeron para mostrar la herramienta; no representan una tienda real ni demuestran causas.',
    interestH: '¿Te serviría una comparación mensual?',
    interestP: '¿Te serviría una comparación mensual automática a un precio orientativo de 19 US$/mes más impuestos aplicables? Este servicio todavía no está disponible. Escríbenos indicando si completaste un cruce con tus propios archivos y si pagarías ese precio. Es una expresión de interés, no un pedido ni una suscripción. El enlace no adjunta archivos ni resultados: abre tu aplicación de correo y tú decides qué enviar.',
    interestLink: 'Enviar comentarios por correo', interestPrivacy: 'Cómo tratamos estos correos',
    interestSubject: 'Order audit: comparación mensual automática',
    statusCancelled: 'cancelado',
  },
};
const UI = TEXT[L];

const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
const out = $('result');
const state = {shopify: null, ga4: null, example: false, settings: null};
const BOM = String.fromCharCode(0xfeff);
// A newer selection or "Clear data" invalidates a file read that is still in progress.
const readVersion = {shopify: 0, ga4: 0};
let downloadUrl = null;

// ---------- Example (fictional store) ----------

function exampleFiles() {
  const head = 'Name,Email,Financial Status,Currency,Subtotal,Shipping,Taxes,Total,Discount Amount,Created at,Lineitem quantity,'
    + 'Lineitem name,Canceled at,Payment Method,Refunded Amount,Id,Source';
  const rows = [head];
  const ga4 = ['# ----------------------------------------', '# Example (fictional store)', '# Start date: 20260901',
    '# End date: 20260930', '# ----------------------------------------',
    'Transaction ID,Ecommerce purchases,Purchase revenue'];
  for (let i = 0; i < 30; i++) {
    const n = 1001 + i;
    const day = String(1 + i).padStart(2, '0');
    const sub = 40 + (i % 7) * 10;
    const paypal = i % 5 === 3;
    const pos = i === 7;
    rows.push([`#${n}`, `buyer${i}@example.com`, 'paid', 'USD', sub.toFixed(2), '5.00', (sub * 0.16).toFixed(2),
      (sub * 1.16 + 5).toFixed(2), '0.00', `2026-09-${day} 1${i % 10}:20:00 -0600`, '1', 'Example item', '',
      paypal ? 'PayPal Express Checkout' : 'Shopify Payments', '0.00', String(7000000000000 + n), pos ? 'pos' : 'web'].join(','));
    rows.push([`#${n}`, `buyer${i}@example.com`, '', '', '', '', '', '', '', `2026-09-${day} 1${i % 10}:20:00 -0600`, '1',
      'Second item', '', '', '', '', ''].join(','));
    if (paypal || pos) continue;
    if (n === 1012) {
      ga4.push(`#${n},1,${sub.toFixed(2)}`, `${7000000000000 + n},1,${sub.toFixed(2)}`);
    } else if (n === 1020) {
      ga4.push(`#${n},1,${(sub * 1.16 + 5).toFixed(2)}`);
    } else {
      ga4.push(`#${n},1,${sub.toFixed(2)}`);
    }
  }
  ga4.push('#TEST-01,1,10.00', '(not set),2,95.00');
  return {shopify: rows.join('\n'), ga4: ga4.join('\n')};
}

// ---------- Settings ----------

function defaultSettings(shop) {
  const sources = [...new Set(shop.orders.map((o) => o.source || '(empty)'))].sort();
  const currencies = [...new Set(shop.orders.map((o) => o.currency).filter(Boolean))].sort();
  return {
    available: sources, sources: sources.includes('web') ? ['web'] : sources, excludeCancelled: true,
    currencies, currency: '', basis: '', scopeConfirmed: false,
  };
}

function settingsBox() {
  const s = state.settings;
  const box = el('section', undefined, 'hit settings');
  box.append(el('h2', UI.settingsH));
  const src = el('fieldset');
  src.append(el('legend', UI.sourcesL));
  for (const v of s.available) {
    const lab = el('label', undefined, 'check');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = s.sources.includes(v);
    cb.addEventListener('change', () => {
      s.sources = cb.checked ? [...s.sources, v] : s.sources.filter((x) => x !== v);
      renderResults();
    });
    lab.append(cb, ` ${v}`);
    src.append(lab);
  }
  box.append(src);
  const can = el('label', undefined, 'check');
  const cc = el('input');
  cc.type = 'checkbox';
  cc.checked = s.excludeCancelled;
  cc.addEventListener('change', () => {
    s.excludeCancelled = cc.checked;
    renderResults();
  });
  can.append(cc, ` ${UI.cancelledL}`);
  box.append(can);
  const scope = el('label', undefined, 'check scope');
  const sc = el('input');
  sc.type = 'checkbox';
  sc.checked = s.scopeConfirmed;
  sc.addEventListener('change', () => {
    s.scopeConfirmed = sc.checked;
    renderResults();
  });
  scope.append(sc, ` ${UI.scopeL}`);
  box.append(scope);
  const select = (label, value, options, onChange) => {
    const lab = el('label', undefined, 'field');
    lab.append(el('span', label));
    const sel = el('select');
    for (const [v, t] of options) {
      const o = el('option', t);
      o.value = v;
      o.selected = v === value;
      sel.append(o);
    }
    sel.addEventListener('change', () => {
      onChange(sel.value);
      const note = sel.closest('.settings').querySelector('p.note');
      if (note) note.remove();
      const cur = state.settings.currency;
      if (cur && cur !== '__other') sel.closest('.settings').append(el('p', UI.toleranceNote(cur), 'note'));
      renderResults();
    });
    lab.append(sel);
    return lab;
  };
  box.append(select(UI.currencyL, s.currency, [['', UI.notSelected], ...s.currencies.map((c) => [c, c]),
    ['__other', UI.otherCurrency]], (v) => { s.currency = v; }));
  box.append(select(UI.basisL, s.basis, [['', UI.notSelected], ...Object.entries(UI.basisNames)],
    (v) => { s.basis = v; }));
  if (s.currency && s.currency !== '__other') box.append(el('p', UI.toleranceNote(s.currency), 'note'));
  return box;
}

// ---------- Rendering ----------

function table(head, rows) {
  const wrap = el('div', undefined, 'table');
  const t = el('table', undefined, 'kv');
  const tr = el('tr');
  for (const h of head) tr.append(el('th', h));
  t.append(tr);
  for (const r of rows.slice(0, MAX_ROWS)) {
    const row = el('tr');
    r.forEach((c, i) => row.append(el('td', c === null || c === undefined ? '' : String(c), i === 0 ? 'mono nowrap' : 'mono')));
    t.append(row);
  }
  wrap.append(t);
  if (rows.length > MAX_ROWS) wrap.append(el('p', UI.more(rows.length), 'note'));
  return wrap;
}

function group(key, head, rows, open, count = rows.length) {
  if (!rows.length) return null;
  const d = el('details', undefined, 'group');
  d.open = open && rows.length <= 25;
  const s = el('summary');
  s.append(el('strong', UI.groups[key]), ` (${count})`);
  d.append(s, table(head, rows));
  return d;
}

const GROUPS = (r, k, reason, buckets) => [
  group('missing', [k.order, k.created, k.total, k.currency, k.source, k.payment, k.status],
    r.missing.map((o) => [o.name, o.createdAt, money(o.total), o.currency, o.source, o.payment, status(o)]), true),
  group('duplicates', [k.order, k.ids, k.purchases, k.revenue],
    r.duplicates.map((d) => [d.order.name, ids(d.ids), d.purchases, money(d.revenue)]), true),
  group('amountDiffs', [k.order, k.revenue, k.expected, k.currency],
    r.amountDiffs.map((d) => [d.order.name, money(d.revenue), money(d.expected), d.currency]), true),
  group('notComparable', [k.order, k.revenue, k.total, k.subtotal, k.currency, k.reason],
    r.notComparable.map((d) => [d.order.name, money(d.revenue), money(d.order.total), money(d.order.subtotal), d.order.currency, reason(d.reason)]), false),
  group('onlyInGa4', [k.id, k.purchases, k.revenue],
    r.onlyInGa4.map((t) => [t.id, t.purchases, money(t.revenue)]), true),
  group('ambiguous', [k.id, k.candidates], r.ambiguous.map((a) => [a.transaction.id, ids(a.orders)]), true),
  group('unresolvedLinks', [k.order, k.ids, k.purchases], r.unresolvedLinks.map((u) => [u.order.name, ids(u.ids), u.purchases]), true),
  group('zeroPurchases', [k.id, k.revenue, k.candidates],
    r.zeroPurchases.map((z) => [z.transaction.id, money(z.transaction.revenue), ids(z.orders)]), false),
  group('matchedExcluded', [k.order, k.ids, k.reason], r.matchedExcluded.map((m) => [m.order.name, ids(m.ids), reason(m.reason)]), false),
  group('conflicts', [k.order], r.conflicts.map((n) => [n]), true),
  ...buckets.map(([key, b]) => group(key, [k.rows, k.purchases, k.revenue], [[b.rows, b.purchases, money(b.revenue)]], true,
    key === 'unidentifiable' ? b.rows : b.purchases)),
  group('excluded', [k.order, k.created, k.source, k.reason],
    r.excluded.map((e) => [e.order.name, e.order.createdAt, e.order.source, reason(e.reason)]), false),
];

const status = (o) => (o.cancelled ? UI.statusCancelled : o.financialStatus);
const money = (v) => (v === null || v === undefined ? '' : String(v));
const ids = (a) => a.join(' · ');

function revoke() {
  if (downloadUrl) {
    URL.revokeObjectURL(downloadUrl);
    downloadUrl = null;
  }
}

function clearButton() {
  const p = el('p', undefined, 'cta');
  const b = el('button', UI.clear, 'ghost');
  b.type = 'button';
  b.addEventListener('click', clearAll);
  p.append(b);
  return p;
}

// Draws everything: notes, settings and results. Changing a setting redraws only the results (renderResults), so the
// focus stays on the control.
function render() {
  revoke();
  out.replaceChildren();
  if (!state.shopify && !state.ga4) {
    out.append(el('p', UI.empty, 'note'));
    return;
  }
  for (const p of [state.shopify, state.ga4]) {
    if (p?.error) {
      const msg = UI.errors[p.error];
      out.append(el('p', typeof msg === 'function' ? msg(p.detail || {}) : msg || p.error, 'summary bad'));
    }
  }
  if (state.shopify?.error || state.ga4?.error) {
    out.append(clearButton());
    return;
  }
  if (!state.shopify || !state.ga4) {
    out.append(el('p', UI.needOther(state.shopify ? UI.ga4Name : UI.shopifyName), 'note'), clearButton());
    return;
  }
  if (state.example) out.append(el('p', UI.exampleNote, 'warn'));
  for (const w of [...state.shopify.warnings, ...state.ga4.warnings]) out.append(el('p', UI.warnings[w] || w, 'warn'));
  if (!state.settings) state.settings = defaultSettings(state.shopify);
  out.append(settingsBox());
  const results = el('div');
  results.id = 'results';
  out.append(results);
  renderResults();
}

function contextLines(r, s) {
  const cx = UI.csvContext;
  const cur = s.currency && s.currency !== '__other' ? s.currency : '';
  const lines = [
    `${cx.status}: ${UI.status[r.status]}`,
    `${cx.settings}: ${cx.sources} = ${s.sources.join(' + ') || '-'}; ${cx.cancelled} = ${s.excludeCancelled ? cx.yes : cx.no}; `
      + `${cx.currency} = ${cur || cx.none}; ${cx.basis} = ${s.basis ? UI.basisNames[s.basis] : cx.none}; `
      + `${cx.tolerance} = ${cur ? `${tolerance(cur)} ${cur}` : '-'}; `
      + `${cx.range} = ${state.ga4.range ? `${state.ga4.range.start} – ${state.ga4.range.end}` : cx.unknown}; `
      + `${cx.scope} = ${s.scopeConfirmed ? cx.yes : cx.no}`,
  ];
  for (const x of r.signals.filter((y) => PENDING.has(y.code) && UI.signals[y.code])) {
    const shown = Array.isArray(x.formats) ? {...x, formats: x.formats.map((f) => UI.formats[f] || f)} : x;
    lines.push(`${cx.pending}: ${UI.signals[x.code](shown)}`);
  }
  for (const w of [...state.shopify.warnings, ...state.ga4.warnings]) {
    lines.push(`${cx.pending}: ${UI.warnings[w] || w}`);
  }
  return lines;
}
const PENDING = new Set(['recent_data', 'unknown_range', 'purchases_without_id', 'aggregated_rows', 'rows_without_id',
  'ambiguous_ids', 'conflicting_order_rows', 'ids_without_purchases', 'amounts_not_compared', 'amounts_not_comparable']);

function renderResults() {
  revoke();
  const host = $('results');
  host.replaceChildren();
  const s = state.settings;
  const currency = s.currency && s.currency !== '__other' ? s.currency : null;
  const r = auditOrders(state.shopify, state.ga4, {
    today: new Date().toLocaleDateString('sv'), // local YYYY-MM-DD
    sources: s.sources.map((v) => (v === '(empty)' ? '' : v)), excludeCancelled: s.excludeCancelled,
    currency, basis: s.basis || null, scopeConfirmed: s.scopeConfirmed,
  });
  if (r.error) {
    host.append(
      el('p', UI.errors[r.error] || r.error, 'summary bad'),
      clearButton()
    );
    return;
  }
  const c = r.counts;
  const statusLine = el('p', UI.status[r.status], r.clean ? 'summary good' : r.status === 'insufficient' ? 'summary bad' : 'summary warnbox');
  statusLine.setAttribute('role', 'status');
  host.append(statusLine, el('p', UI.summary(c), 'note'));
  if (r.clean) host.append(el('p', UI.allGood, 'note'));

  const signals = r.signals.filter((x) => UI.signals[x.code]);
  if (signals.length) {
    const box = el('section', undefined, 'hit');
    box.append(el('h2', UI.patternsH), el('p', UI.patternsNote, 'note'));
    const ul = el('ul', undefined, 'problems');
    for (const x of signals) {
      const shown = Array.isArray(x.formats) ? {...x, formats: x.formats.map((f) => UI.formats[f] || f)} : x;
      ul.append(el('li', UI.signals[x.code](shown)));
    }
    box.append(ul);
    host.append(box);
  }

  const k = UI.cols;
  const reason = (x) => UI.reasons[x] || x;
  const buckets = Object.entries(r.ga4Buckets).filter(([, b]) => b.rows);
  host.append(...GROUPS(r, k, reason, buckets).filter(Boolean));

  if (c.missing) {
    for (const dim of ['source', 'payment']) {
      const rows = r.breakdown[dim].filter((g) => g.missing).map((g) => [g.key, g.orders, g.missing]);
      if (rows.length) host.append(el('h3', UI.byH[dim]), table([k.key, k.count, k.missingCount], rows));
    }
  }

  const p = clearButton();
  if (!r.clean) {
    const labels = {...UI.csv, ...UI.groups};
    for (const [key, t] of Object.entries(UI.reasons)) labels[`reason_${key}`] = t;
    for (const [key, t] of Object.entries(UI.basisNames)) labels[`basis_${key}`] = t;
    const note = [...(state.example ? [UI.exampleNote] : []), ...contextLines(r, s)];
    const csv = resultCsv(r, labels, L === 'es' ? ';' : ',', note);
    downloadUrl = URL.createObjectURL(new Blob([BOM + csv], {type: 'text/csv;charset=utf-8'}));
    const a = el('a', UI.download, 'button ghost');
    a.href = downloadUrl;
    a.download = L === 'es' ? 'pedidos-vs-ga4.csv' : 'orders-vs-ga4.csv';
    p.prepend(a, ' ');
  }
  host.append(p);

  const interest = el('div', undefined, 'box');
  interest.append(el('h2', UI.interestH), el('p', UI.interestP));
  const mail = el('a', UI.interestLink, 'button ghost');
  mail.href = `mailto:studio@montherionlabs.com?subject=${encodeURIComponent(UI.interestSubject)}`;
  const priv = el('a', UI.interestPrivacy);
  priv.href = PRIVACY;
  const line = el('p', undefined, 'cta');
  line.append(mail, ' ', priv);
  interest.append(line);
  host.append(interest);
}

// ---------- Inputs ----------

function clearAll() {
  readVersion.shopify++;
  readVersion.ga4++;
  revoke();
  state.shopify = null;
  state.ga4 = null;
  state.example = false;
  state.settings = null;
  $('shopify-file').value = '';
  $('ga4-file').value = '';
  $('shopify-name').textContent = '';
  $('ga4-name').textContent = '';
  render();
}

async function load(which, input) {
  const f = input.files && input.files[0];
  if (!f) return;
  if (state.example) clearAll();
  const version = ++readVersion[which];
  input.value = '';
  if (f.size > MAX_BYTES) {
    state[which] = null;
    $(`${which}-name`).textContent = UI.tooBig;
  } else {
    // Parse at once and keep only the parsed records; the file text is not kept.
    let text;
    try {
      text = await f.text();
    } catch {
      if (version !== readVersion[which]) return;

      state[which] = {error: 'read_failed'};
      if (which === 'shopify') state.settings = null;
      else if (state.settings) state.settings.scopeConfirmed = false;

      $(`${which}-name`).textContent = UI.loaded(
        which === 'shopify' ? UI.shopifyName : UI.ga4Name,
        f.name
      );
      render();
      return;
    }
    if (version !== readVersion[which]) return;
    state[which] = which === 'shopify' ? readShopifyOrders(text) : readGa4Transactions(text);
    $(`${which}-name`).textContent = UI.loaded(which === 'shopify' ? UI.shopifyName : UI.ga4Name, f.name);
    if (which === 'shopify') state.settings = null;
    else if (state.settings) state.settings.scopeConfirmed = false;
  }
  render();
}

$('shopify-file').addEventListener('change', (e) => load('shopify', e.target));
$('ga4-file').addEventListener('change', (e) => load('ga4', e.target));
$('example').addEventListener('click', () => {
  clearAll();
  const ex = exampleFiles();
  state.shopify = readShopifyOrders(ex.shopify);
  state.ga4 = readGa4Transactions(ex.ga4);
  state.example = true;
  $('shopify-name').textContent = `${UI.loaded(UI.shopifyName, L === 'es' ? 'ejemplo' : 'example')} ·`;
  $('ga4-name').textContent = UI.loaded(UI.ga4Name, L === 'es' ? 'ejemplo' : 'example');
  render();
});
render();

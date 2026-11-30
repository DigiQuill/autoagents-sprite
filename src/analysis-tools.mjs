const operations = ['sum', 'difference', 'product', 'quotient', 'percentage', 'percent_change', 'statistics'];
const binaryOperations = new Set(['difference', 'quotient', 'percentage', 'percent_change']);
const maxOperands = 512;
const maxSelectedColumns = 12;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function checked(value, precision) {
  if (!Number.isFinite(value)) throw new Error('The result exceeds the numeric range.');
  const number = precision === undefined ? value : Number(value.toFixed(precision));
  return Object.is(number, -0) ? 0 : number;
}

function sum(values) {
  let total = 0;
  let correction = 0;
  for (const value of values) {
    const next = total + value;
    correction += Math.abs(total) >= Math.abs(value) ? (total - next) + value : (value - next) + total;
    total = next;
  }
  return total + correction;
}

function statistics(values, precision) {
  if (!values.length) return { count: 0 };
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[middle] : sorted[middle - 1] / 2 + sorted[middle] / 2;
  const total = sum(values);
  return {
    count: sorted.length, sum: checked(total, precision), mean: checked(total / sorted.length, precision),
    min: checked(sorted[0], precision), max: checked(sorted.at(-1), precision), median: checked(median, precision),
  };
}

const calculate = {
  description: 'Calculate from numbers without guessing. Use sum, difference, product, quotient, percentage (value / total × 100), percent_change ((new - old) / abs(old) × 100, pass old then new), or statistics (count, total, mean, min, max, median). Input {"operation":"sum","values":[12.5,7.25],"precision":2}. Precision is optional decimal places.',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['operation', 'values'],
    properties: {
      operation: { type: 'string', enum: operations },
      values: { type: 'array', items: { type: 'number' }, minItems: 1, maxItems: maxOperands },
      precision: { type: 'integer', minimum: 0, maximum: 12 },
    },
  },
  run({ operation, values, precision }) {
    if (!operations.includes(operation) || !Array.isArray(values) || !values.length ||
        values.length > maxOperands || !values.every(Number.isFinite)) {
      throw new Error('Select a calculation and provide between 1 and 512 finite numbers.');
    }
    if (precision !== undefined && (!Number.isSafeInteger(precision) || precision < 0 || precision > 12)) {
      throw new Error('Precision must be an integer from 0 through 12.');
    }
    if (binaryOperations.has(operation) && values.length !== 2) {
      throw new Error('Provide exactly two numbers for this calculation.');
    }
    const [first, second] = values;
    if ((['quotient', 'percentage'].includes(operation) && second === 0) ||
        (operation === 'percent_change' && first === 0)) throw new Error('Division by zero is undefined.');
    if (operation === 'statistics') return { operation, ...statistics(values, precision) };
    const result = {
      sum: () => sum(values),
      difference: () => first - second,
      product: () => values.reduce((product, value) => product * value, 1),
      quotient: () => first / second,
      percentage: () => first / second * 100,
      percent_change: () => (second - first) / Math.abs(first) * 100,
    }[operation]();
    return { operation, result: checked(result, precision) };
  },
};

function numberInCell(value) {
  if (Number.isFinite(value)) return value;
  if (typeof value !== 'string' || !decimal.test(value.trim())) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

export function createAnalysisTools(attachments) {
  const tools = { calculate };
  if (!attachments.some(file => file.tables?.some(table => table.rows))) return tools;
  tools.summarize_table = {
    description: 'Read a CSV, TSV, or XLSX attachment and get numeric statistics computed over all its data rows. Use an attachment ID, optionally a 1-based worksheet number and up to 12 distinct 1-based columns. The first row is a header by default. Input {"id":"file-1","table":1,"columns":[2,3],"header":true}. Missing and nonnumeric cells are counted separately.',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['id'],
      properties: {
        id: { type: 'string' },
        table: { type: 'integer', minimum: 1 },
        columns: { type: 'array', items: { type: 'integer', minimum: 1 }, minItems: 1, maxItems: maxSelectedColumns },
        header: { type: 'boolean' },
      },
    },
    run({ id, table = 1, columns, header = true }) {
      const file = attachments.find(item => item.id === id);
      const selected = file?.tables?.[table - 1];
      if (!Number.isSafeInteger(table) || table < 1 || !selected) {
        throw new Error('Select an uploaded CSV, TSV, or XLSX and a valid worksheet number.');
      }
      if (!selected.rows) throw new Error('This table exceeds the analysis limits. Use a smaller export or read the attachment.');
      if (typeof header !== 'boolean') throw new Error('Set header to true or false.');
      const { rows } = selected;
      const columnCount = rows.reduce((width, row) => Math.max(width, row.length), 0);
      const indices = columns === undefined
        ? Array.from({ length: Math.min(columnCount, maxSelectedColumns) }, (_, index) => index + 1) : columns;
      if (!Array.isArray(indices) || indices.length > maxSelectedColumns ||
          new Set(indices).size !== indices.length ||
          indices.some(index => !Number.isSafeInteger(index) || index < 1 || index > columnCount) ||
          (columns !== undefined && !indices.length)) {
        throw new Error('Select up to 12 distinct column numbers present in the table.');
      }
      const firstDataRow = header ? 1 : 0;
      return {
        id, name: file.name, table, tableName: selected.name.slice(0, 120), tableCount: file.tables.length,
        rowCount: Math.max(0, rows.length - firstDataRow), columnCount,
        statistics: indices.map(column => {
          const index = column - 1;
          const values = [];
          let blanks = 0;
          let nonnumeric = 0;
          for (let row = firstDataRow; row < rows.length; row++) {
            const cell = rows[row][index];
            const value = numberInCell(cell);
            if (value !== undefined) values.push(value);
            else if (cell == null || (typeof cell === 'string' && !cell.trim())) blanks++;
            else nonnumeric++;
          }
          const label = header ? String(rows[0]?.[index] ?? '').trim().slice(0, 100) : '';
          return { column, label: label || 'Column ' + column, blanks, nonnumeric, ...statistics(values) };
        }),
      };
    },
  };
  return tools;
}

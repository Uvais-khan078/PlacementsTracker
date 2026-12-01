import { readSheet } from 'read-excel-file/browser';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_ROWS_WITH_HEADER = 251;
const MAX_COLUMNS = 30;

/** Reads the first worksheet locally. Selecting a file never sends it to the backend. */
export async function readExcelWorksheet(file: File): Promise<string[][]> {
  if (!file.name.toLowerCase().endsWith('.xlsx')) {
    throw new Error('Choose an .xlsx Excel workbook. Save .xls files as .xlsx first.');
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error('Excel files must be 10 MB or smaller.');
  }

  const rows = await readSheet<string>(file, 1, {
    parseNumber: (value) => value,
    trim: true,
  });
  const matrix = rows.map((row) => row.map((cell) => {
    if (cell === null) return '';
    if (cell instanceof Date) return cell.toISOString();
    return String(cell).trim();
  }));
  while (matrix.length && matrix[matrix.length - 1].every((cell) => !cell)) matrix.pop();

  if (!matrix.length) throw new Error('The first worksheet is empty.');
  if (matrix.length > MAX_ROWS_WITH_HEADER) {
    throw new Error('Excel files can contain at most 250 data rows plus one header row.');
  }
  if (matrix.some((row) => row.length > MAX_COLUMNS)) {
    throw new Error(`The first worksheet can contain at most ${MAX_COLUMNS} columns.`);
  }
  return matrix;
}

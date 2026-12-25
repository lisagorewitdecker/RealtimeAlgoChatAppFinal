import * as schema from "@workspace/db/schema";

type Row = Record<string, any>;
type Table = Record<PropertyKey, any>;
type Column = { table?: Table; dataType?: string; columnType?: string };
type Condition = { kind: string; [key: string]: any };

const tableNameSymbol = Symbol.for("drizzle:Name");

function getTableName(table: Table): string {
  const name = table[tableNameSymbol];
  if (typeof name !== "string") {
    throw new Error("Database double received an unknown table");
  }
  return name;
}

function getTableColumns(table: Table): Array<[string, Column]> {
  return Object.entries(table).filter((entry): entry is [string, Column] => {
    const column = entry[1] as Column;
    return column?.table === table;
  });
}

function getColumnKey(column: Column): string | undefined {
  if (!column.table) return undefined;
  return getTableColumns(column.table).find(([, candidate]) => candidate === column)?.[0];
}

function getValue(row: Row, column: Column): any {
  const key = getColumnKey(column);
  return key === undefined ? undefined : row[key];
}

function compareValues(left: any, right: any): number {
  const leftValue = left instanceof Date ? left.getTime() : left;
  const rightValue = right instanceof Date ? right.getTime() : right;
  if (leftValue === rightValue) return 0;
  if (leftValue == null) return -1;
  if (rightValue == null) return 1;
  return leftValue < rightValue ? -1 : 1;
}

function evaluateCondition(row: Row, condition?: Condition): boolean {
  if (!condition) return true;
  const value = getValue(row, condition.column);
  switch (condition.kind) {
    case "and":
      return condition.conditions.every((part: Condition) => evaluateCondition(row, part));
    case "or":
      return condition.conditions.some((part: Condition) => evaluateCondition(row, part));
    case "not":
      return !evaluateCondition(row, condition.condition);
    case "eq":
      return compareValues(value, condition.value) === 0;
    case "ne":
      return compareValues(value, condition.value) !== 0;
    case "gt":
      return compareValues(value, condition.value) > 0;
    case "gte":
      return compareValues(value, condition.value) >= 0;
    case "lt":
      return compareValues(value, condition.value) < 0;
    case "lte":
      return compareValues(value, condition.value) <= 0;
    case "isNull":
      return value == null;
    case "isNotNull":
      return value != null;
    case "inArray":
      return condition.values.some((candidate: any) => compareValues(value, candidate) === 0);
    case "sql":
      return true;
    default:
      return true;
  }
}

function isAggregate(value: any): value is { kind: "count" | "max"; column?: Column } {
  return value?.kind === "count" || value?.kind === "max";
}

function evaluateAggregate(value: { kind: "count" | "max"; column?: Column }, rows: Row[]): any {
  const values = value.column ? rows.map((row) => getValue(row, value.column!)) : rows;
  if (value.kind === "count") {
    return value.column ? values.filter((item) => item != null).length : rows.length;
  }
  const present = values.filter((item) => item != null);
  return present.reduce<any>(
    (largest, item) => (largest === undefined || compareValues(item, largest) > 0 ? item : largest),
    undefined,
  ) ?? null;
}

function projectRow(selection: Row | undefined, row: Row, group: Row[] = [row]): Row {
  if (!selection) return { ...row };
  return Object.fromEntries(
    Object.entries(selection).map(([key, value]) => [
      key,
      isAggregate(value)
        ? evaluateAggregate(value, group)
        : value && typeof value === "object" && "table" in value
          ? getValue(row, value)
          : value?.kind === "sql"
            ? undefined
            : value,
    ]),
  );
}

function groupRows(rows: Row[], groupBy: Column[]): Row[][] {
  if (!groupBy.length) return [rows];
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const key = JSON.stringify(groupBy.map((column) => {
      const value = getValue(row, column);
      return value instanceof Date ? value.toISOString() : value;
    }));
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

function normalizeOrder(order: any): { column?: Column; direction: "asc" | "desc" } {
  if (order?.kind === "order") {
    return { column: order.column, direction: order.direction };
  }
  return { column: order, direction: "asc" };
}

function makeDatabase() {
  const tables = new Map<string, Table[]>();
  const getRows = (table: Table): Table[] => {
    const name = getTableName(table);
    let rows = tables.get(name);
    if (!rows) {
      rows = [];
      tables.set(name, rows);
    }
    return rows;
  };

  const db: any = {
    select(selection?: Row) {
      let table: Table | undefined;
      let where: Condition | undefined;
      let groupBy: Column[] = [];
      let orderBy: any[] = [];
      let maxRows: number | undefined;
      const query: any = {
        from(nextTable: Table) {
          table = nextTable;
          return query;
        },
        where(condition: Condition) {
          where = condition;
          return query;
        },
        groupBy(...columns: Column[]) {
          groupBy = columns;
          return query;
        },
        orderBy(...orders: any[]) {
          orderBy = orders;
          return query;
        },
        limit(count: number) {
          maxRows = count;
          return query;
        },
        then(resolve: (value: any) => unknown, reject: (error: unknown) => unknown) {
          try {
            if (!table) throw new Error("Select query has no table");
            const rows = getRows(table).filter((row) => evaluateCondition(row, where));
            let result: Row[];
            if (groupBy.length || Object.values(selection ?? {}).some(isAggregate)) {
              result = groupRows(rows, groupBy).map((group) =>
                projectRow(selection, group[0] ?? {}, group),
              );
            } else {
              result = rows.map((row) => projectRow(selection, row));
            }
            if (orderBy.length) {
              result.sort((left, right) => {
                for (const rawOrder of orderBy) {
                  const { column, direction } = normalizeOrder(rawOrder);
                  const key = column ? getColumnKey(column) : undefined;
                  const comparison = compareValues(key ? left[key] : undefined, key ? right[key] : undefined);
                  if (comparison !== 0) return direction === "desc" ? -comparison : comparison;
                }
                return 0;
              });
            }
            if (maxRows !== undefined) result = result.slice(0, maxRows);
            return Promise.resolve(result).then(resolve, reject);
          } catch (error) {
            return Promise.reject(error).then(resolve, reject);
          }
        },
      };
      return query;
    },
    insert(table: Table) {
      let values: Row | Row[] = {};
      let doNothing = false;
      let conflictConfig: any;
      let returning: Row | undefined;
      let executed: Promise<Row[]> | undefined;

      const materialize = (input: Row): Row => {
        const row = { ...input };
        for (const [key, column] of getTableColumns(table) as Array<[string, any]>) {
          if (Object.prototype.hasOwnProperty.call(row, key)) continue;
          if (typeof column.defaultFn === "function") {
            row[key] = column.defaultFn();
          } else if (column.default !== undefined && typeof column.default !== "object") {
            row[key] = column.default;
          } else if (column.hasDefault && column.dataType === "date") {
            row[key] = new Date();
          } else if (column.columnType === "PgSerial") {
            const existing = getRows(table).reduce((largest, current) => Math.max(largest, current[key] ?? 0), 0);
            row[key] = existing + 1;
          } else {
            row[key] = null;
          }
        }
        return row;
      };

      const execute = async (): Promise<Row[]> => {
        if (executed) return executed;
        executed = Promise.resolve().then(() => {
          const inserted: Row[] = [];
          const rows = getRows(table);
          const primaryKeys = (getTableColumns(table) as Array<[string, any]>)
            .filter(([, column]) => column.primary)
            .map(([key]) => key);
          for (const input of Array.isArray(values) ? values : [values]) {
            const row = materialize(input);
            const conflict = rows.find((existing) => {
              const keys = conflictConfig?.target
                ? (Array.isArray(conflictConfig.target) ? conflictConfig.target : [conflictConfig.target])
                    .map((column: Column) => getColumnKey(column))
                : primaryKeys;
              return keys.length > 0 && keys.every((key: string) => existing[key] === row[key]);
            });
            if (conflict) {
              if (!doNothing && conflictConfig?.set) Object.assign(conflict, conflictConfig.set);
              if (returning) inserted.push(projectRow(returning, conflict));
              continue;
            }
            rows.push(row);
            inserted.push(returning ? projectRow(returning, row) : { ...row });
          }
          return inserted;
        });
        return executed;
      };

      const mutation: any = {
        values(nextValues: Row | Row[]) {
          values = nextValues;
          return mutation;
        },
        onConflictDoNothing() {
          doNothing = true;
          return mutation;
        },
        onConflictDoUpdate(config: any) {
          conflictConfig = config;
          return mutation;
        },
        returning(selection?: Row) {
          returning = selection;
          return mutation;
        },
        then(resolve: (value: any) => unknown, reject: (error: unknown) => unknown) {
          return execute().then(resolve, reject);
        },
      };
      return mutation;
    },
    update(table: Table) {
      let changes: Row = {};
      let returning: Row | undefined;
      const mutation: any = {
        set(nextChanges: Row) {
          changes = nextChanges;
          return mutation;
        },
        where(condition: Condition) {
          const updated = getRows(table).filter((row) => evaluateCondition(row, condition));
          for (const row of updated) Object.assign(row, changes);
          return Promise.resolve(updated.map((row) => projectRow(returning, row)));
        },
        returning(selection?: Row) {
          returning = selection;
          return mutation;
        },
      };
      return mutation;
    },
    delete(table: Table) {
      const mutation: any = {
        where(condition?: Condition) {
          const rows = getRows(table);
          const deleted = rows.filter((row) => evaluateCondition(row, condition));
          const remaining = rows.filter((row) => !evaluateCondition(row, condition));
          tables.set(getTableName(table), remaining);
          return Promise.resolve(deleted.map((row) => ({ ...row })));
        },
        then(resolve: (value: any) => unknown, reject: (error: unknown) => unknown) {
          return mutation.where().then(resolve, reject);
        },
      };
      return mutation;
    },
    transaction(callback: (transaction: any) => unknown) {
      return callback(db);
    },
  };

  return db;
}

function getSchemaExports(): Row {
  return { ...schema };
}

export function createUnreachableDatabaseModule(): Row {
  const unavailable = () => {
    throw new Error("This test must not access the database");
  };
  const db = new Proxy({}, { get: () => unavailable }) as Row;
  const pool = new Proxy({}, { get: () => unavailable }) as Row;
  return { ...getSchemaExports(), db, pool };
}

export function createInMemoryDatabaseModule(): Row {
  return { ...getSchemaExports(), db: makeDatabase(), pool: {} };
}

export function createDrizzleOperatorModule(): Row {
  const operator = (kind: string) => (...args: any[]) => {
    if (kind === "and" || kind === "or") {
      return { kind, conditions: args.filter(Boolean) };
    }
    if (kind === "not") return { kind, condition: args[0] };
    if (kind === "inArray") return { kind, column: args[0], values: args[1] };
    if (kind === "count" || kind === "max") return { kind, column: args[0] };
    if (kind === "asc" || kind === "desc") {
      return { kind: "order", column: args[0], direction: kind };
    }
    if (kind === "isNull" || kind === "isNotNull") return { kind, column: args[0] };
    if (kind === "sql") return { kind, template: args[0], values: args.slice(1) };
    return { kind, column: args[0], value: args[1] };
  };

  return {
    and: operator("and"),
    asc: operator("asc"),
    count: operator("count"),
    desc: operator("desc"),
    eq: operator("eq"),
    gt: operator("gt"),
    gte: operator("gte"),
    inArray: operator("inArray"),
    isNotNull: operator("isNotNull"),
    isNull: operator("isNull"),
    lt: operator("lt"),
    lte: operator("lte"),
    max: operator("max"),
    ne: operator("ne"),
    not: operator("not"),
    or: operator("or"),
    sql: operator("sql"),
  };
}
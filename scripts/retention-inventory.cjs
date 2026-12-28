/* eslint-disable */
// What the retention rules would remove, row by row (28 November 2026, before
// R-20 step 1 removes anything for good). Runs INSIDE the rehearsal image on
// the throwaway copy of the live database — never on production.
//
//   1. Every row a switched-on rule takes, with what it is: kinds, dates, how
//      long ago it was deleted, who deleted it (a role from the audit log, or
//      the program itself), whether a living row replaced it, and what goes
//      with it (cascades) or loses a link (SET NULL).
//   2. The rows the rules hold back (STILL_NEEDED), counted by reason.
//   3. The removal itself, on the copy, and every table compared before and
//      after: anything that changed beyond the rows listed and their own
//      cascades fails.
//
// Prints kinds, dates, counts, roles and the first 8 characters of ids.
// Never a name, a note, a title, a phone or any free text: the copy holds
// real people.
//
//   node retention-inventory.cjs        (APP_ROOT to override)
'use strict';

const APP_ROOT = process.env.APP_ROOT || '/app';
const req = (m) => require(require.resolve(m, { paths: [APP_ROOT] }));

const describe = (e) => (e && e.constructor && e.constructor.name) || typeof e;
for (const ev of ['unhandledRejection', 'uncaughtException'])
  process.on(ev, (e) => {
    console.log(`INVENTORY STOPPED: unhandled ${describe(e)}`);
    process.exit(3);
  });

const TABLE = {
  'deleted:co-visit-items': 'co_visit_items',
  absences: 'absences',
  'deleted:absences': 'absences',
  'deleted:assignments': 'assignments',
  'deleted:special-events': 'special_events',
  'deleted:talk-exchange': 'talk_exchange',
  'deleted:visiting-speakers': 'visiting_speakers',
};
const ENTITY_TYPE = {
  co_visit_items: 'co_visit_item',
  absences: 'absence',
  assignments: 'assignment',
  special_events: 'special_event',
  talk_exchange: 'talk_exchange',
  visiting_speakers: 'visiting_speaker',
};

const short = (id) => (id ? String(id).slice(0, 8) : '—');
const d = (v) =>
  v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : '—';
const yn = (b) => (b ? 'да' : 'нет');

async function main() {
  const { NestFactory } = req('@nestjs/core');
  const { DataSource } = req('typeorm');
  const { AppModule } = require(APP_ROOT + '/dist/src/app.module');
  const { RetentionService } = require(
    APP_ROOT + '/dist/src/retention/retention.service',
  );
  const { RETENTION_RULES, cutoffDate } = require(
    APP_ROOT + '/dist/src/retention/retention-rules',
  );
  const { todayIn } = require(APP_ROOT + '/dist/src/common/congregation-clock');

  const errors = [];
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: {
      log() {},
      warn() {},
      debug() {},
      verbose() {},
      error: (...a) =>
        errors.push(
          typeof a[a.length - 1] === 'string' ? a[a.length - 1] : '?',
        ),
      fatal: (...a) => errors.push('fatal'),
    },
    abortOnError: false,
  });
  const { SchedulerRegistry } = req('@nestjs/schedule');
  for (const job of app.get(SchedulerRegistry).getCronJobs().values())
    job.stop();

  const ds = app.get(DataSource);
  const svc = app.get(RetentionService);
  const q = (sql, args = []) => ds.query(sql, args);

  // ---- the whole database before ----
  const tables = (
    await q(`SELECT table_name t FROM information_schema.tables
             WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`)
  ).map((r) => r.t);
  const fks = await q(`
    SELECT c.conrelid::regclass::text t, a.attname col, c.confrelid::regclass::text target,
           c.confdeltype kind
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f' AND c.confdeltype IN ('c','n')`);
  const cascade = fks.filter((f) => f.kind === 'c');
  const setNull = fks.filter((f) => f.kind === 'n');
  const hasId = new Set(
    (
      await q(`SELECT table_name t FROM information_schema.columns
               WHERE table_schema = 'public' AND column_name = 'id'`)
    ).map((r) => r.t),
  );
  const snapshot = async () => {
    const s = {};
    for (const t of tables)
      s[t] = (await q(`SELECT count(*)::int n FROM "${t}"`))[0].n;
    for (const f of setNull)
      s[`${f.t}.${f.col} set`] = (
        await q(
          `SELECT count(*)::int n FROM "${f.t}" WHERE "${f.col}" IS NOT NULL`,
        )
      )[0].n;
    return s;
  };
  const before = await snapshot();

  // ---- who deleted: the audit log keeps a year ----
  const roleOf = new Map(
    (await q(`SELECT id, role FROM users`)).map((u) => [u.id, u.role]),
  );
  const deletedBy = async (table, id) => {
    const rows = await q(
      `SELECT action, source, actor_user_id, created_at FROM audit_logs
        WHERE entity_type = $1 AND entity_id = $2 AND action = 'DELETE'
        ORDER BY created_at DESC LIMIT 1`,
      [ENTITY_TYPE[table], id],
    );
    if (!rows.length) return 'нет записи об удалении';
    const r = rows[0];
    if (r.source === 'system') return `программа ${d(r.created_at)}`;
    return `${roleOf.get(r.actor_user_id) || 'учётная запись уже удалена'} ${d(r.created_at)}`;
  };

  async function describeRow(table, id) {
    const by = await deletedBy(table, id);
    if (table === 'absences') {
      const [r] = await q(
        `SELECT a.start_date, a.end_date, a.deleted_at, a.created_at,
                a.special_event_id IS NOT NULL ev, a.talk_exchange_id IS NOT NULL tx,
                a.pioneer_school_duty_id IS NOT NULL school,
                p.deleted_at IS NOT NULL pub_gone
           FROM absences a LEFT JOIN publishers p ON p.id = a.publisher_id WHERE a.id = $1`,
        [id],
      );
      const len = r.end_date
        ? Math.round(
            (Date.parse(d(r.end_date)) - Date.parse(d(r.start_date))) / 864e5,
          ) + 1
        : 1;
      const from = r.ev
        ? 'событие'
        : r.tx
          ? 'поездка с речью'
          : r.school
            ? 'школа пионеров'
            : 'личное';
      return `отсутствие ${short(id)}: ${d(r.start_date)}…${r.end_date ? d(r.end_date) : '(один день)'} (${len} дн.), откуда: ${from}, удалено: ${r.deleted_at ? d(r.deleted_at) + ' — ' + by : 'нет'}, карточка возвещателя удалена: ${yn(r.pub_gone)}`;
    }
    if (table === 'assignments') {
      const [r] = await q(
        `SELECT a.week_start_date, a.event_type, a.part_key, a.status, a.deleted_at,
                a.publisher_id IS NOT NULL OR a.assistant_publisher_id IS NOT NULL OR a.speaker_name IS NOT NULL who,
                EXISTS (SELECT 1 FROM assignments b WHERE b.congregation_id = a.congregation_id
                          AND b.week_start_date = a.week_start_date AND b.event_type = a.event_type
                          AND b.part_key = a.part_key AND b.deleted_at IS NULL) replaced
           FROM assignments a WHERE a.id = $1`,
        [id],
      );
      return `часть ${short(id)}: неделя ${d(r.week_start_date)} ${r.event_type}/${r.part_key}, статус ${r.status}, кто-то назначен: ${yn(r.who)}, на её месте живая часть: ${yn(r.replaced)}, удалена ${d(r.deleted_at)} — ${by}`;
    }
    if (table === 'special_events') {
      const [r] = await q(
        `SELECT type, date, end_date, deleted_at, elsewhere,
                jsonb_typeof(co_revert_data) = 'array' AND jsonb_array_length(co_revert_data) > 0 has_revert,
                EXISTS (SELECT 1 FROM special_events o
                         WHERE o.congregation_id = e.congregation_id AND o.type = e.type
                           AND o.deleted_at IS NULL
                           AND o.date <= coalesce(e.end_date, e.date)
                           AND coalesce(o.end_date, o.date) >= e.date) live_twin
           FROM special_events e WHERE id = $1`,
        [id],
      );
      const kids = [];
      for (const f of cascade.filter((x) => x.target === 'special_events')) {
        const n = (
          await q(
            `SELECT count(*)::int n FROM "${f.t}" WHERE "${f.col}" = $1`,
            [id],
          )
        )[0].n;
        if (n) kids.push(`${f.t} ${n}`);
      }
      const links = [];
      for (const f of setNull.filter((x) => x.target === 'special_events')) {
        const n = (
          await q(
            `SELECT count(*)::int n FROM "${f.t}" WHERE "${f.col}" = $1`,
            [id],
          )
        )[0].n;
        if (n) links.push(`${f.t}.${f.col} ${n}`);
      }
      const when =
        Date.parse(d(r.date)) < Date.parse(d(r.deleted_at))
          ? 'уже прошло'
          : 'ещё не наступило';
      return `событие ${short(id)}: вид ${r.type}${r.elsewhere ? ' (в другом месте)' : ''}, дата ${d(r.date)}${r.end_date ? '…' + d(r.end_date) : ''}, при удалении ${when}, данные отмены визита: ${yn(r.has_revert)}, на эти даты живое событие того же вида: ${yn(r.live_twin)}, удалено ${d(r.deleted_at)} — ${by}; уйдёт с ним: ${kids.join(', ') || 'ничего'}; потеряют ссылку: ${links.join(', ') || 'никто'}`;
    }
    if (table === 'talk_exchange') {
      const [r] = await q(
        `SELECT t.direction, t.date, t.status, t.origin, t.deleted_at,
                t.visiting_speaker_id IS NOT NULL card, t.speaker_name IS NOT NULL named,
                t.linked_absence_id IS NOT NULL abs,
                EXISTS (SELECT 1 FROM talk_exchange u WHERE u.congregation_id = t.congregation_id
                          AND u.date = t.date AND u.direction = t.direction AND u.deleted_at IS NULL) replaced
           FROM talk_exchange t WHERE t.id = $1`,
        [id],
      );
      const links = [];
      for (const f of setNull.filter((x) => x.target === 'talk_exchange')) {
        const n = (
          await q(
            `SELECT count(*)::int n FROM "${f.t}" WHERE "${f.col}" = $1`,
            [id],
          )
        )[0].n;
        if (n) links.push(`${f.t}.${f.col} ${n}`);
      }
      return `запись журнала речей ${short(id)}: ${r.direction}, дата ${d(r.date)}, статус ${r.status}, откуда ${r.origin || '—'}, докладчик: ${r.card ? 'карточка' : r.named ? 'имя' : 'нет'}, на эту дату живая запись: ${yn(r.replaced)}, удалена ${d(r.deleted_at)} — ${by}; потеряют ссылку: ${links.join(', ') || 'никто'}`;
    }
    if (table === 'visiting_speakers') {
      const [r] = await q(
        `SELECT deleted_at, auto_created, circuit_overseer, merged_into_id IS NOT NULL merged,
                cardinality(coalesce(talk_numbers, '{}')) talks
           FROM visiting_speakers WHERE id = $1`,
        [id],
      );
      const kids = [];
      for (const f of cascade.filter((x) => x.target === 'visiting_speakers')) {
        const n = (
          await q(
            `SELECT count(*)::int n FROM "${f.t}" WHERE "${f.col}" = $1`,
            [id],
          )
        )[0].n;
        if (n) kids.push(`${f.t} ${n}`);
      }
      return `карточка докладчика ${short(id)}: создана ${r.auto_created ? 'программой' : 'человеком'}, районный: ${yn(r.circuit_overseer)}, сама объединена в другую: ${yn(r.merged)}, речей в карточке ${r.talks}, удалена ${d(r.deleted_at)} — ${by}; уйдёт с ней: ${kids.join(', ') || 'ничего'}`;
    }
    if (table === 'co_visit_items') {
      const [r] = await q(
        `SELECT i.kind, i.item_date, i.for_wife, i.deleted_at,
                e.deleted_at IS NOT NULL visit_gone,
                EXISTS (SELECT 1 FROM co_visit_items o
                         WHERE o.special_event_id = i.special_event_id AND o.kind = i.kind
                           AND o.item_date = i.item_date AND o.deleted_at IS NULL) replaced
           FROM co_visit_items i JOIN special_events e ON e.id = i.special_event_id
          WHERE i.id = $1`,
        [id],
      );
      return `строка визита ${short(id)}: вид ${r.kind}${r.for_wife ? ' (жена)' : ''}, дата ${d(r.item_date)}, визит удалён: ${yn(r.visit_gone)}, в тот день живая строка того же вида: ${yn(r.replaced)}, удалена ${d(r.deleted_at)} — ${by}`;
    }
    return `${table} ${short(id)}`;
  }

  // What one rule's rows take with them: the whole cascade closure, the
  // links that point at them, and their own links.
  async function expectFor(table, ids) {
    const take = new Map([[table, new Set(ids)]]);
    const gone = new Map([...take].map(([t, set]) => [t, new Set(set)]));
    const leafCount = {}; // children without an id column, counted per parent table
    for (let changed = true; changed; ) {
      changed = false;
      for (const f of cascade) {
        const parents = [...(gone.get(f.target) || [])];
        if (!parents.length) continue;
        if (!hasId.has(f.t)) {
          leafCount[`${f.t}.${f.col}`] = (
            await q(
              `SELECT count(*)::int n FROM "${f.t}" WHERE "${f.col}" = ANY($1::uuid[])`,
              [parents],
            )
          )[0].n;
          continue;
        }
        const kids = (
          await q(
            `SELECT id FROM "${f.t}" WHERE "${f.col}" = ANY($1::uuid[])`,
            [parents],
          )
        ).map((r) => r.id);
        const set = gone.get(f.t) || new Set();
        for (const id of kids)
          if (!set.has(id)) {
            set.add(id);
            changed = true;
          }
        gone.set(f.t, set);
      }
    }
    for (const [t, set] of gone) expected[t] = (expected[t] || 0) + set.size;
    for (const [key, n] of Object.entries(leafCount)) {
      const t = key.split('.')[0];
      expected[t] = (expected[t] || 0) + n;
      cascadedTotal[t] = (cascadedTotal[t] || 0) + n;
    }
    // A row that goes takes its own links with it: counted as cleared too.
    for (const f of fks) {
      const own = [...(gone.get(f.t) || [])];
      if (!own.length || f.kind !== 'n' || !hasId.has(f.t)) continue;
      const n = (
        await q(
          `SELECT count(*)::int n FROM "${f.t}" WHERE id = ANY($1::uuid[]) AND "${f.col}" IS NOT NULL`,
          [own],
        )
      )[0].n;
      expectNulls[`${f.t}.${f.col} set`] =
        (expectNulls[`${f.t}.${f.col} set`] || 0) + n;
    }
    for (const f of setNull) {
      const parents = [...(gone.get(f.target) || [])];
      if (!parents.length) continue;
      const own = [...(gone.get(f.t) || [])];
      const n = (
        await q(
          `SELECT count(*)::int n FROM "${f.t}" WHERE "${f.col}" = ANY($1::uuid[])
             ${hasId.has(f.t) ? 'AND NOT (id = ANY($2::uuid[]))' : ''}`,
          hasId.has(f.t) ? [parents, own] : [parents],
        )
      )[0].n;
      expectNulls[`${f.t}.${f.col} set`] =
        (expectNulls[`${f.t}.${f.col} set`] || 0) + n;
    }
    for (const [t, set] of gone) {
      const n = set.size - (t === table ? ids.length : 0);
      if (n) cascadedTotal[t] = (cascadedTotal[t] || 0) + n;
    }
  }

  // ---- rule by rule, in the order the night runs them ----
  // Each rule is listed on the state the rules before it left, its own
  // cascade and cleared links are counted, and then it removes — the same
  // condition and the same delete as the night (applyDated). A row held only
  // by a row an earlier rule removed goes with this rule, as at night.
  const congregations = await q(
    `SELECT id, timezone FROM congregations ORDER BY created_at`,
  );
  const expected = {}; // table -> rows expected to disappear
  const expectNulls = {}; // "table.col set" -> links expected to clear
  const cascadedTotal = {};
  const done = {};
  let bad = 0;
  let ci = 0;
  for (const c of congregations) {
    ci++;
    const today = todayIn(new Date(), c.timezone);
    let header = false;
    const say = (l) => {
      if (!header) console.log(`\n== Собрание ${ci} (сегодня ${today})`);
      header = true;
      console.log(l);
    };
    for (const rule of RETENTION_RULES) {
      // Counted rules act by their own statement and are not listed row by
      // row: said by number, so that «clean» never hides them.
      if (rule.kind === 'counted' && rule.apply) {
        const from = rule.keptFrom(today);
        const n = await rule.count(ds, c.id, from);
        if (n) say(`  ${rule.key}: ${n} — срок до ${from} (только число)`);
      }
      if (rule.kind === 'counted' || !rule.on) continue;
      // Rules switched on since (December 2026) are listed by their entity.
      const table = TABLE[rule.key] || ds.getMetadata(rule.entity).tableName;
      const cut = cutoffDate(today, rule.keep);
      const where = await svc.pastWhere(rule, c.id, cut);
      const ids = (
        await ds
          .getRepository(rule.entity)
          .find({ where, withDeleted: true, select: { id: true } })
      ).map((r) => r.id);
      if (rule.kind === 'soft-deleted' && (rule.heldIds || rule.keepWhile)) {
        const all = (
          await q(
            `SELECT count(*)::int n FROM "${table}" WHERE congregation_id = $1 AND deleted_at < $2`,
            [c.id, cut],
          )
        )[0].n;
        if (all !== ids.length)
          say(`  ${rule.key}: удерживается ${all - ids.length} (${rule.kept})`);
      }
      if (!ids.length) continue;
      say(`  ${rule.key}: ${ids.length} — срок до ${cut}`);
      for (const id of ids) say('    ' + (await describeRow(table, id)));
      await expectFor(table, ids);
      const res = await ds
        .createQueryBuilder()
        .delete()
        .from(rule.entity)
        .where(await svc.pastWhere(rule, c.id, cut))
        .execute();
      done[rule.key] = (done[rule.key] || 0) + (res.affected ?? 0);
      if ((res.affected ?? 0) !== ids.length) {
        bad++;
        say(
          `  НЕ ТАК ${rule.key}: перечислено ${ids.length}, удалено ${res.affected}`,
        );
      }
    }
  }
  const cascaded = Object.entries(cascadedTotal).filter(([, n]) => n > 0);
  console.log(
    `\n== Уйдёт вместе с ними (каскадом): ${cascaded.map(([t, n]) => `${t} ${n}`).join(', ') || 'ничего'}`,
  );

  // The night itself, after the list: nothing may be left for it.
  const left = {};
  for (const c of congregations)
    for (const [k, n] of Object.entries(await svc.applyDated(c.id)))
      if (n) left[k] = (left[k] || 0) + n;
  if (Object.keys(left).length) {
    bad++;
    console.log(
      `  НЕ ТАК ночное удаление нашло ещё: ${Object.entries(left)
        .map(([k, n]) => `${k}=${n}`)
        .join(' ')}`,
    );
  }
  const after = await snapshot();

  console.log('\n== Вся база до и после удаления (на копии)');
  for (const key of Object.keys(before)) {
    const diff = before[key] - after[key];
    const isLink = key.endsWith(' set');
    const want = isLink ? expectNulls[key] || 0 : expected[key] || 0;
    if (diff === 0 && want === 0) continue;
    const ok = diff === want;
    if (!ok) bad++;
    console.log(
      `  ${ok ? 'ok  ' : 'НЕ ТАК'} ${key}: ${isLink ? 'ссылок снято' : 'строк ушло'} ${diff}, ожидалось ${want}`,
    );
  }
  console.log(
    `  удаление сказало: ${
      Object.entries(done)
        .map(([k, n]) => `${k}=${n}`)
        .join(' ') || 'ничего'
    }`,
  );
  if (errors.length) {
    bad++;
    console.log(
      `  НЕ ТАК ошибки в журнале от: ${[...new Set(errors)].join(', ')}`,
    );
  }
  console.log(
    bad
      ? `\nINVENTORY FOUND ${bad} PROBLEM(S)`
      : '\nINVENTORY CLEAN: removed exactly the rows listed and what is their own',
  );
  await app.close();
  process.exit(bad ? 1 : 0);
}

main().catch((e) => {
  console.log(`INVENTORY STOPPED: ${describe(e)}`);
  process.exit(2);
});

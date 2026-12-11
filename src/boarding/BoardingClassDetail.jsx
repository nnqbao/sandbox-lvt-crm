import React, { useMemo, useState } from 'react';
import { useMutation, useQuery } from 'convex/react';
import { anyApi } from 'convex/server';
import { messageFor } from '../lib/appErrorMessage';
import BoardingModal from './BoardingModal.jsx';
import { AllergyBadge, AllergyBanner } from './AllergyAlert.jsx';
import { DIET_LABELS, DIET_OPTIONS, MENU_LABELS, formatVnDate, genderLabel, todayVn } from './boardingMealLabels.js';

function fold(text) {
  return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase();
}

/** One lớp bán trú: its students and how each eats; managers also add / move / remove students. */
export default function BoardingClassDetail({ classId, schoolYearId, classes, onBack }) {
  const [date, setDate] = useState(todayVn());
  const data = useQuery(anyApi.boardingMeals.classDetail, { classId, date });
  const updateMember = useMutation(anyApi.boardingMeals.updateMember);
  const removeMember = useMutation(anyApi.boardingMeals.removeMember);
  const moveMember = useMutation(anyApi.boardingMeals.moveMember);
  const [dialog, setDialog] = useState(null); // { kind: 'meal' | 'remove' | 'move' | 'add', member? }
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('all');

  const members = useMemo(() => {
    const list = data?.members || [];
    const q = fold(search.trim());
    return list.filter((m) => {
      if (q && !fold(`${m.fullName} ${m.mainClass}`).includes(q)) return false;
      if (filter === 'chay') return m.diet !== 'none';
      if (filter === 'today') return m.menuToday !== 'normal';
      if (filter === 'allergy') return Boolean(m.allergyNote);
      return true;
    });
  }, [data, search, filter]);

  if (data === undefined) return <p className="bt-muted">Đang tải lớp bán trú…</p>;
  const canManage = data.canManage;

  const run = async (action, success) => {
    setBusy(true);
    setError('');
    try {
      await action();
      setDialog(null);
      setToast(success);
      window.setTimeout(() => setToast(''), 3000);
    } catch (err) {
      setError(messageFor(err));
    } finally {
      setBusy(false);
    }
  };

  const openMeal = (member) => {
    setError('');
    setForm({
      diet: member.diet,
      allergyNote: member.allergyNote,
      extraChayDates: member.extraChayDates,
      noChayDates: member.noChayDates,
      newDate: date,
    });
    setDialog({ kind: 'meal', member });
  };

  const todayCounts = (data.members || []).reduce(
    (sum, m) => ({ ...sum, [m.menuToday]: (sum[m.menuToday] || 0) + 1 }),
    {},
  );

  return (
    <div className="bt-section">
      <button type="button" className="bt-back" onClick={onBack}>← Tất cả lớp bán trú</button>
      <div className="bt-toolbar">
        <div>
          <h3>{data.class.name}</h3>
          <p className="bt-muted">
            {[data.class.room, genderLabel(data.class.gender)].filter(Boolean).join(' · ')}
            {data.class.room || data.class.gender ? ' · ' : ''}
            {data.members.length} học sinh
          </p>
        </div>
        <div className="bt-toolbar-actions">
          <label className="bt-inline-field">
            Ngày
            <input type="date" value={date} onChange={(e) => setDate(e.target.value || todayVn())} />
          </label>
          {canManage ? (
            <button type="button" className="bt-primary" onClick={() => { setError(''); setDialog({ kind: 'add' }); }}>
              + Thêm học sinh
            </button>
          ) : null}
        </div>
      </div>

      <div className="bt-stat-row" aria-label={`Suất ăn ngày ${formatVnDate(date)}`}>
        {Object.entries(MENU_LABELS).map(([key, label]) => (
          <div key={key} className={`bt-stat bt-stat-${key}`}>
            <span>{label}</span>
            <strong>{todayCounts[key] || 0}</strong>
          </div>
        ))}
      </div>

      <AllergyBanner items={data.members} context="trong lớp" />

      <div className="bt-filters">
        <input
          type="search"
          placeholder="Tìm học sinh hoặc lớp…"
          aria-label="Tìm học sinh"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select aria-label="Lọc học sinh" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="all">Tất cả</option>
          <option value="today">Ăn chay ngày {formatVnDate(date)}</option>
          <option value="chay">Có chế độ ăn chay</option>
          <option value="allergy">Có lưu ý dị ứng</option>
        </select>
      </div>

      {data.members.length === 0 ? (
        <div className="bt-empty">
          {canManage ? 'Lớp chưa có học sinh. Bấm “+ Thêm học sinh” để chọn từ danh sách toàn trường.' : 'Lớp chưa có học sinh.'}
        </div>
      ) : (
        <div className="bt-table-wrap">
          <table className="bt-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Học sinh</th>
                <th>Lớp</th>
                <th>Chế độ ăn</th>
                <th>Ngày {formatVnDate(date)}</th>
                <th aria-label="Thao tác" />
              </tr>
            </thead>
            <tbody>
              {members.map((m, i) => (
                <tr key={m._id} className={m.allergyNote ? 'has-allergy' : ''}>
                  <td>{i + 1}</td>
                  <td>
                    <strong>{m.fullName}</strong>
                    <small>{formatVnDate(m.dateOfBirth)}</small>
                    {m.allergyNote ? <AllergyBadge note={m.allergyNote} /> : null}
                  </td>
                  <td data-label="Lớp">{m.mainClass}</td>
                  <td data-label="Chế độ ăn">
                    {DIET_LABELS[m.diet]}
                    {m.extraChayDates.length || m.noChayDates.length ? (
                      <small>
                        {m.extraChayDates.length ? `+${m.extraChayDates.length} ngày chay riêng` : ''}
                        {m.extraChayDates.length && m.noChayDates.length ? ' · ' : ''}
                        {m.noChayDates.length ? `${m.noChayDates.length} ngày ăn mặn` : ''}
                      </small>
                    ) : null}
                  </td>
                  <td data-label={`Ngày ${formatVnDate(date)}`}>
                    <span className={`bt-menu-chip bt-menu-${m.menuToday}`}>{MENU_LABELS[m.menuToday]}</span>
                  </td>
                  <td className="bt-row-actions">
                    <button type="button" onClick={() => openMeal(m)}>Phần ăn</button>
                    {canManage ? (
                      <>
                        <button type="button" onClick={() => { setError(''); setForm({ classId: '' }); setDialog({ kind: 'move', member: m }); }}>
                          Chuyển lớp
                        </button>
                        <button type="button" className="bt-danger" onClick={() => { setError(''); setDialog({ kind: 'remove', member: m }); }}>
                          Bỏ ra
                        </button>
                      </>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {dialog?.kind === 'meal' ? (
        <BoardingModal
          title="Phần ăn của học sinh"
          subtitle={`${dialog.member.fullName} · ${dialog.member.mainClass}`}
          busy={busy}
          error={error}
          onClose={() => setDialog(null)}
          submitLabel="Lưu"
          onSubmit={() =>
            run(
              () =>
                updateMember({
                  memberId: dialog.member._id,
                  diet: form.diet,
                  allergyNote: form.allergyNote,
                  extraChayDates: form.extraChayDates,
                  noChayDates: form.noChayDates,
                }),
              'Đã lưu phần ăn.',
            )
          }
        >
          <fieldset className="bt-field">
            <legend>Chế độ ăn</legend>
            <div className="bt-radio-row">
              {DIET_OPTIONS.map(([value, label]) => (
                <label key={value}>
                  <input type="radio" name="diet" checked={form.diet === value} onChange={() => setForm({ ...form, diet: value })} />
                  {label}
                </label>
              ))}
            </div>
            <small className="bt-muted">
              Chay Phật giáo / Công giáo tự theo Lịch ngày chay do Quản lý bán trú đặt. Chay cả năm ăn thực đơn Chay Phật giáo mỗi ngày.
            </small>
          </fieldset>
          <label className="bt-field bt-field-allergy">
            <span><span aria-hidden="true">⚠</span> Lưu ý dị ứng (bếp và giáo viên đều thấy)</span>
            <input
              maxLength={300}
              value={form.allergyNote}
              onChange={(e) => setForm({ ...form, allergyNote: e.target.value })}
              placeholder="Ví dụ: tôm, hải sản, đậu phộng"
            />
          </label>
          <fieldset className="bt-field">
            <legend>Bổ sung riêng cho em này</legend>
            <div className="bt-inline-row">
              <input type="date" aria-label="Ngày" value={form.newDate} onChange={(e) => setForm({ ...form, newDate: e.target.value })} />
              <button
                type="button"
                className="bt-secondary"
                disabled={!form.newDate}
                onClick={() =>
                  setForm({
                    ...form,
                    extraChayDates: [...new Set([...form.extraChayDates, form.newDate])].sort(),
                    noChayDates: form.noChayDates.filter((d) => d !== form.newDate),
                  })
                }
              >
                + Ăn chay ngày này
              </button>
              <button
                type="button"
                className="bt-secondary"
                disabled={!form.newDate}
                onClick={() =>
                  setForm({
                    ...form,
                    noChayDates: [...new Set([...form.noChayDates, form.newDate])].sort(),
                    extraChayDates: form.extraChayDates.filter((d) => d !== form.newDate),
                  })
                }
              >
                + Ăn mặn ngày này
              </button>
            </div>
            {form.extraChayDates.length || form.noChayDates.length ? (
              <ul className="bt-date-chips">
                {form.extraChayDates.map((d) => (
                  <li key={`c${d}`} className="bt-chip-chay">
                    Chay {formatVnDate(d)}
                    <button type="button" aria-label={`Bỏ ngày chay ${formatVnDate(d)}`} onClick={() => setForm({ ...form, extraChayDates: form.extraChayDates.filter((x) => x !== d) })}>×</button>
                  </li>
                ))}
                {form.noChayDates.map((d) => (
                  <li key={`n${d}`}>
                    Ăn mặn {formatVnDate(d)}
                    <button type="button" aria-label={`Bỏ ngày ăn mặn ${formatVnDate(d)}`} onClick={() => setForm({ ...form, noChayDates: form.noChayDates.filter((x) => x !== d) })}>×</button>
                  </li>
                ))}
              </ul>
            ) : (
              <small className="bt-muted">Dùng khi lịch chay chung bị thiếu hoặc sai ngày của riêng em này.</small>
            )}
          </fieldset>
        </BoardingModal>
      ) : null}

      {dialog?.kind === 'remove' ? (
        <BoardingModal
          title={`Bỏ ${dialog.member.fullName} khỏi lớp bán trú?`}
          subtitle="Em sẽ không còn được tính suất ăn bán trú. Có thể thêm lại sau."
          busy={busy}
          error={error}
          onClose={() => setDialog(null)}
          submitLabel="Bỏ ra"
          onSubmit={() => run(() => removeMember({ memberId: dialog.member._id }), 'Đã bỏ học sinh khỏi lớp bán trú.')}
        />
      ) : null}

      {dialog?.kind === 'move' ? (
        <BoardingModal
          title="Chuyển sang lớp bán trú khác"
          subtitle={dialog.member.fullName}
          busy={busy}
          error={error}
          onClose={() => setDialog(null)}
          submitLabel="Chuyển"
          onSubmit={() => run(() => moveMember({ memberId: dialog.member._id, classId: form.classId }), 'Đã chuyển lớp bán trú.')}
        >
          <label className="bt-field">
            Lớp bán trú mới
            <select required value={form.classId} onChange={(e) => setForm({ classId: e.target.value })}>
              <option value="">Chọn lớp…</option>
              {classes
                .filter((c) => c._id !== classId)
                .map((c) => (
                  <option key={c._id} value={c._id}>
                    {c.name}{c.room ? ` — ${c.room}` : ''}
                  </option>
                ))}
            </select>
          </label>
        </BoardingModal>
      ) : null}

      {dialog?.kind === 'add' ? (
        <AddStudentsDialog
          classId={classId}
          className={data.class.name}
          schoolYearId={schoolYearId}
          onClose={() => setDialog(null)}
          onDone={(message) => {
            setDialog(null);
            setToast(message);
            window.setTimeout(() => setToast(''), 4000);
          }}
        />
      ) : null}

      {toast ? <div className="bt-toast" role="status">{toast}</div> : null}
    </div>
  );
}

/** Pick students from the whole-school list (search by name or main class); no regular-class screens. */
function AddStudentsDialog({ classId, className, schoolYearId, onClose, onDone }) {
  const students = useQuery(anyApi.boardingMeals.studentPicker, { schoolYearId });
  const addMembers = useMutation(anyApi.boardingMeals.addMembers);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const q = fold(search.trim());
  const visible = useMemo(
    () => (students || []).filter((s) => !q || fold(`${s.fullName} ${s.mainClass}`).includes(q)).slice(0, 200),
    [students, q],
  );

  return (
    <BoardingModal
      title={`Thêm học sinh vào ${className}`}
      subtitle="Tìm theo họ tên hoặc lớp (ví dụ “7/3”). Học sinh đã ở lớp bán trú khác không chọn được."
      busy={busy}
      error={error}
      wide
      onClose={onClose}
      submitLabel={`Thêm ${selected.length || ''} học sinh`}
      onSubmit={async () => {
        if (!selected.length) {
          setError('Chưa chọn học sinh nào.');
          return;
        }
        setBusy(true);
        setError('');
        try {
          const result = await addMembers({ classId, studentIds: selected });
          onDone(
            result.skipped.length
              ? `Đã thêm ${result.added} học sinh; ${result.skipped.length} em không thêm được (đã ở lớp bán trú khác).`
              : `Đã thêm ${result.added} học sinh.`,
          );
        } catch (err) {
          setError(messageFor(err));
        } finally {
          setBusy(false);
        }
      }}
    >
      <input
        type="search"
        className="bt-search"
        autoFocus
        placeholder="Tìm học sinh…"
        aria-label="Tìm học sinh"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {students === undefined ? (
        <p className="bt-muted">Đang tải danh sách học sinh…</p>
      ) : (
        <>
          <p className="bt-muted">
            {visible.length === 200 ? 'Hiện 200 em đầu — gõ thêm để thu hẹp.' : `${visible.length} học sinh`} · Đã chọn {selected.length}
          </p>
          <ul className="bt-check-list bt-pick-list">
            {visible.map((s) => {
              const taken = Boolean(s.boardingClassId);
              return (
                <li key={s._id} className={taken ? 'is-taken' : ''}>
                  <label>
                    <input
                      type="checkbox"
                      disabled={taken}
                      checked={selected.includes(s._id)}
                      onChange={(e) => setSelected((ids) => (e.target.checked ? [...ids, s._id] : ids.filter((id) => id !== s._id)))}
                    />
                    <span>{s.fullName}</span>
                    <small>
                      {s.mainClass}
                      {s.dateOfBirth ? ` · ${formatVnDate(s.dateOfBirth)}` : ''}
                      {taken ? ` · đang ở ${s.boardingClassName}` : ''}
                    </small>
                  </label>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </BoardingModal>
  );
}

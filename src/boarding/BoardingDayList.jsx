import React, { useState } from 'react';
import { useQuery } from 'convex/react';
import { anyApi } from 'convex/server';
import * as XLSX from 'xlsx';
import { DIET_LABELS, MENU_LABELS, formatVnDate, todayVn } from './boardingMealLabels.js';
import { AllergyBadge, AllergyBanner } from './AllergyAlert.jsx';

function exportDayList(data) {
  const header = ['STT', 'Lớp bán trú', 'Phòng', 'Họ và tên', 'Ngày sinh', 'Giới tính', 'Lớp', 'Chế độ ăn', 'Suất hôm nay', 'Lưu ý dị ứng'];
  const rows = data.rows.map((r, i) => [
    i + 1,
    r.className,
    r.room,
    r.fullName,
    formatVnDate(r.dateOfBirth),
    r.gender,
    r.mainClass,
    DIET_LABELS[r.diet],
    MENU_LABELS[r.menu],
    r.allergyNote,
  ]);
  const byClass = new Map();
  for (const r of data.rows) {
    const key = `${r.className}|${r.room}`;
    const entry = byClass.get(key) || { className: r.className, room: r.room, total: 0, normal: 0, buddhist: 0, catholic: 0 };
    entry.total += 1;
    entry[r.menu] += 1;
    byClass.set(key, entry);
  }
  const summary = [
    [`TỔNG HỢP SUẤT ĂN BÁN TRÚ NGÀY ${formatVnDate(data.date)}`],
    [],
    ['Lớp bán trú', 'Phòng', 'Tổng suất', 'Bình thường', 'Chay Phật giáo', 'Chay Công giáo'],
    ...[...byClass.values()].map((c) => [c.className, c.room, c.total, c.normal, c.buddhist, c.catholic]),
    ['Toàn trường', '', data.totals.total, data.totals.normal, data.totals.buddhist, data.totals.catholic],
    [],
    [`Học sinh có lưu ý dị ứng: ${data.rows.filter((r) => r.allergyNote).length} — xem sheet LUU Y DI UNG`],
  ];
  // Allergy notes go first so the kitchen sees them before anything else.
  const allergies = data.rows.filter((r) => r.allergyNote);
  const allergySheet = [
    [`⚠ LƯU Ý DỊ ỨNG NGÀY ${formatVnDate(data.date)} — ${allergies.length} học sinh`],
    [],
    ['STT', 'Họ và tên', 'Lớp', 'Lớp bán trú', 'Phòng', 'Suất hôm nay', 'KHÔNG ĐƯỢC ĂN / DỊ ỨNG'],
    ...allergies.map((r, i) => [i + 1, r.fullName, r.mainClass, r.className, r.room, MENU_LABELS[r.menu], r.allergyNote]),
  ];
  const book = XLSX.utils.book_new();
  if (allergies.length) {
    const sheet = XLSX.utils.aoa_to_sheet(allergySheet);
    sheet['!cols'] = [{ wch: 5 }, { wch: 28 }, { wch: 7 }, { wch: 20 }, { wch: 16 }, { wch: 15 }, { wch: 40 }];
    XLSX.utils.book_append_sheet(book, sheet, 'LUU Y DI UNG');
  }
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(summary), 'Tong hop');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([header, ...rows]), 'Danh sach');
  XLSX.writeFile(book, `ban_tru_${data.date}.xlsx`);
}

/** Danh sách học sinh ăn bán trú trong ngày + xuất Excel (đợt 2 sẽ trừ học sinh vắng). */
export default function BoardingDayList() {
  const [date, setDate] = useState(todayVn());
  const data = useQuery(anyApi.boardingMeals.dayList, { date });

  return (
    <div className="bt-section">
      <div className="bt-toolbar">
        <div>
          <h3>Danh sách ăn bán trú</h3>
          <p className="bt-muted">Học sinh của các lớp bán trú bạn xem được, theo chế độ ăn của ngày đã chọn.</p>
        </div>
        <div className="bt-toolbar-actions">
          <label className="bt-inline-field">
            Ngày
            <input type="date" value={date} onChange={(e) => setDate(e.target.value || todayVn())} />
          </label>
          <button type="button" className="bt-primary" disabled={!data || !data.rows.length} onClick={() => exportDayList(data)}>
            Xuất Excel
          </button>
        </div>
      </div>
      {data === undefined ? (
        <p className="bt-muted">Đang tải…</p>
      ) : (
        <>
          <div className="bt-stat-row">
            <div className="bt-stat"><span>Tổng suất</span><strong>{data.totals.total}</strong></div>
            {Object.entries(MENU_LABELS).map(([key, label]) => (
              <div key={key} className={`bt-stat bt-stat-${key}`}><span>{label}</span><strong>{data.totals[key]}</strong></div>
            ))}
          </div>
          <AllergyBanner items={data.rows} context={`ăn bán trú ngày ${formatVnDate(date)}`} />
          {data.rows.length === 0 ? (
            <div className="bt-empty">Không có học sinh bán trú nào trong ngày {formatVnDate(date)}.</div>
          ) : (
            <div className="bt-table-wrap">
              <table className="bt-table">
                <thead>
                  <tr><th>#</th><th>Học sinh</th><th>Lớp</th><th>Lớp bán trú</th><th>Suất</th></tr>
                </thead>
                <tbody>
                  {data.rows.map((r, i) => (
                    <tr key={`${r.className}-${r.fullName}-${i}`} className={r.allergyNote ? 'has-allergy' : ''}>
                      <td>{i + 1}</td>
                      <td>
                        <strong>{r.fullName}</strong>
                        <small>{[formatVnDate(r.dateOfBirth), r.gender].filter(Boolean).join(' · ')}</small>
                        {r.allergyNote ? <AllergyBadge note={r.allergyNote} /> : null}
                      </td>
                      <td data-label="Lớp">{r.mainClass}</td>
                      <td data-label="Lớp bán trú">{r.className}<small>{r.room}</small></td>
                      <td data-label="Suất"><span className={`bt-menu-chip bt-menu-${r.menu}`}>{MENU_LABELS[r.menu]}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

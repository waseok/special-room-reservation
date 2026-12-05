/**
 * 메인 애플리케이션 로직
 */

// 전역 상태
const AppState = {
    currentRoomId: null,
    currentWeek: new Date(), // 현재 선택된 주의 기준 날짜
    viewMode: 'week', // 'week' | 'month'
    reservations: [],
    rooms: [],
    draggedRoom: null, // 드래그 중인 특별실
    draggedReservation: null // 드래그 중인 예약(같은 방 안에서 시간 이동용)
};

// 공통 비밀번호 (특별실 삭제 / 예약 수정·삭제)
// 힌트: 학교 전화번호 뒷 4자리
const COMMON_PASSWORD = '8714';
const COMMON_PASSWORD_HINT = '학교 전화번호 뒷 4자리';

/**
 * 시간표 슬롯 정의
 * - id: 저장/매칭에 쓰이는 period 키(숫자 교시 또는 확장 슬롯 문자열)
 * - label: 화면에 표시할 라벨
 * - time: 화면에 표시할 시간 문자열
 * - gradeGroup: 학년군 시각 구분용 CSS 키 (g12 / g34 / g56 / 혼합)
 * - kind: lunch | period5 | (일반)
 * - startMin/endMin: 같은 날 시간 겹침(충돌) 검출용(분 단위, 자정 기준)
 *
 * NOTE:
 * - 기존 데이터(1~10교시)는 id가 "1"~"10"인 슬롯으로 그대로 호환됩니다.
 * - 4/5교시·급식은 학년군(1–2 / 3–4 / 5–6) 시간대가 달라 분리합니다.
 * - period 키(LUNCH_E 등)는 기존 예약과 호환을 위해 변경하지 않습니다.
 */
const SCHEDULE_SLOTS = [
    { id: '1', label: '1교시', time: '09:00~09:40', gradeGroup: 'all', startMin: 9 * 60, endMin: 9 * 60 + 40 },
    { id: '2', label: '2교시', time: '09:50~10:30', gradeGroup: 'all', startMin: 9 * 60 + 50, endMin: 10 * 60 + 30 },
    { id: '3', label: '3교시', time: '10:40~11:20', gradeGroup: 'all', startMin: 10 * 60 + 40, endMin: 11 * 60 + 20 },
    // 시간 순서: 1–2 급식 → 3–6 4교시 → …
    { id: 'LUNCH_E', label: '급식(1–2)', time: '11:20~12:10', gradeGroup: 'g12', kind: 'lunch', startMin: 11 * 60 + 20, endMin: 12 * 60 + 10 },
    { id: '4MH', label: '4교시(3–6)', time: '11:30~12:10', gradeGroup: 'g34-56', startMin: 11 * 60 + 30, endMin: 12 * 60 + 10 },
    { id: '4E', label: '4교시(1–2)', time: '12:10~12:50', gradeGroup: 'g12', startMin: 12 * 60 + 10, endMin: 12 * 60 + 50 },
    { id: 'LUNCH_H', label: '급식(5–6)', time: '12:10~13:00', gradeGroup: 'g56', kind: 'lunch', startMin: 12 * 60 + 10, endMin: 13 * 60 },
    { id: '5M', label: '5교시(3–4)', time: '12:20~13:00', gradeGroup: 'g34', kind: 'period5', startMin: 12 * 60 + 20, endMin: 13 * 60 },
    { id: '5EH', label: '5교시(1–2·5–6)', time: '13:00~13:40', gradeGroup: 'g12-56', kind: 'period5', startMin: 13 * 60, endMin: 13 * 60 + 40 },
    { id: 'LUNCH_M', label: '급식(3–4)', time: '13:00~13:50', gradeGroup: 'g34', kind: 'lunch', startMin: 13 * 60, endMin: 13 * 60 + 50 },
    { id: '6', label: '6교시', time: '13:50~14:30', gradeGroup: 'all', note: '3–4: 월 / 5–6: 월·수·금', startMin: 13 * 60 + 50, endMin: 14 * 60 + 30 },
    { id: '7', label: '7교시', time: '', gradeGroup: 'all' },
    { id: '8', label: '8교시', time: '', gradeGroup: 'all' },
    { id: '9', label: '9교시', time: '', gradeGroup: 'all' },
    { id: '10', label: '10교시', time: '', gradeGroup: 'all' },
];

/**
 * 기본 배정 시간(워터마크) 표시용
 * - roomId 기준으로 우측 상단에 작은 글씨로 보여줍니다.
 * - 값은 현장 규칙에 맞게 자유롭게 수정/확장하세요.
 */
const ROOM_PREASSIGNED_HINTS = {
    // 고정 특별실 예시(필요한 내용으로 교체하세요)
    'room-fixed-music': '',
    'room-fixed-library': '',
    // 사용자가 말한 "다목적실"이 어떤 방인지 확실치 않아 두 고정방에도 자리를 마련해둡니다.
    'room-fixed-4f-meeting': '',
    'room-fixed-1f-av': '',
};

function normalizePeriodKey_(v) {
    if (v == null) return '';
    const s = String(v).trim();
    if (!s) return '';
    const n = Number(s);
    return Number.isFinite(n) ? String(n) : s;
}

function getSlotMeta_(slotId) {
    const key = normalizePeriodKey_(slotId);
    return SCHEDULE_SLOTS.find(s => s.id === key) || { id: key, label: `${key}교시`, time: '' };
}

// ---- Room watermark(기본 배정 시간) ----
const ROOM_HINTS_STORAGE_KEY = 'roomHintById';

/**
 * 슬롯별 예약 조회(하위 호환 포함)
 * - 기존 데이터가 period=4,5(통합)로 저장돼 있으면
 *   신규 2블록(4E/4MH, 5EH/5M)에서도 "예약됨"으로 보이게 합니다.
 */
function getReservationForSlot_(roomId, dateStr, slotId) {
    const key = normalizePeriodKey_(slotId);
    const direct = Storage.getReservation(roomId, dateStr, key);
    if (direct) return direct;
    // legacy fallback
    if (key === '4E' || key === '4MH') return Storage.getReservation(roomId, dateStr, '4');
    if (key === '5EH' || key === '5M') return Storage.getReservation(roomId, dateStr, '5');
    return null;
}

function getRoomHint_(roomId) {
    const rid = String(roomId || '').trim();
    if (!rid) return '';
    try {
        const raw = localStorage.getItem(ROOM_HINTS_STORAGE_KEY);
        const obj = raw ? JSON.parse(raw) : {};
        const v = obj && obj[rid];
        if (v != null && String(v).trim()) return String(v);
    } catch (_) {
        // ignore
    }
    return String(ROOM_PREASSIGNED_HINTS[rid] || '');
}

function setRoomHint_(roomId, text) {
    const rid = String(roomId || '').trim();
    if (!rid) return;
    const v = String(text || '');
    let obj = {};
    try {
        const raw = localStorage.getItem(ROOM_HINTS_STORAGE_KEY);
        obj = raw ? JSON.parse(raw) : {};
    } catch (_) {
        obj = {};
    }
    obj[rid] = v;
    localStorage.setItem(ROOM_HINTS_STORAGE_KEY, JSON.stringify(obj));

    // 서버 공유(여러 PC/브라우저)
    if (typeof SupabaseSync !== 'undefined') {
        const id = `hint-room:${rid}`;
        const payload = { id, kind: 'room', roomId: rid, text: v };
        // NOTE:
        // - 기존 queueSave(디바운스)만 쓰면, 사용자가 바로 새로고침/다른 브라우저 pull이 먼저 오면서
        //   "서버엔 아직 없음 → 로컬이 덮여서 사라짐" 체감이 생길 수 있습니다.
        // - 기본 배정/워터마크는 공유가 목적이므로 즉시 서버에 반영(업서트/삭제)합니다.
        (async () => {
            try {
                if (SupabaseSync.isReady?.()) {
                    if (v.trim()) {
                        await SupabaseSync.upsertHint(payload);
                    } else {
                        await SupabaseSync.deleteHint(id);
                    }
                } else {
                    // 서버 준비가 안 된 경우엔 로컬에만 남김
                }
            } catch (err) {
                console.error('hint sync failed:', err);
            }
        })();
    }
}

// ---- Base timetable per cell (기본 배정 시간: 요일×슬롯 단위) ----
const ROOM_BASE_CELL_HINTS_KEY = 'roomBaseCellHints';

function _loadBaseCellHints_() {
    try {
        const raw = localStorage.getItem(ROOM_BASE_CELL_HINTS_KEY);
        return raw ? (JSON.parse(raw) || {}) : {};
    } catch (_) {
        return {};
    }
}

function _saveBaseCellHints_(obj) {
    try {
        localStorage.setItem(ROOM_BASE_CELL_HINTS_KEY, JSON.stringify(obj || {}));
    } catch (_) {
        // ignore
    }
}

function getBaseCellHint_(roomId, dayIndex, slotId) {
    const rid = String(roomId || '').trim();
    if (!rid) return '';
    const d = Number(dayIndex);
    const s = normalizePeriodKey_(slotId);
    if (!Number.isFinite(d) || d < 0 || d > 4 || !s) return '';

    const all = _loadBaseCellHints_();
    const roomMap = all && all[rid];
    if (!roomMap) return '';
    const key = `${d}:${s}`;
    const v = roomMap[key];
    return v != null ? String(v) : '';
}

function setBaseCellHint_(roomId, dayIndex, slotId, text) {
    const rid = String(roomId || '').trim();
    if (!rid) return;
    const d = Number(dayIndex);
    const s = normalizePeriodKey_(slotId);
    if (!Number.isFinite(d) || d < 0 || d > 4 || !s) return;

    const all = _loadBaseCellHints_();
    if (!all[rid]) all[rid] = {};
    const key = `${d}:${s}`;
    const v = String(text || '');
    if (!v.trim()) {
        delete all[rid][key];
    } else {
        all[rid][key] = v;
    }
    _saveBaseCellHints_(all);

    // 서버 공유(여러 PC/브라우저)
    if (typeof SupabaseSync !== 'undefined') {
        const sid = normalizePeriodKey_(slotId);
        const id = `hint-cell:${rid}:${d}:${sid}`;
        const payload = { id, kind: 'cell', roomId: rid, dayIndex: d, slotId: sid, text: v };
        (async () => {
            try {
                if (SupabaseSync.isReady?.()) {
                    if (v.trim()) {
                        await SupabaseSync.upsertHint(payload);
                    } else {
                        await SupabaseSync.deleteHint(id);
                    }
                }
            } catch (err) {
                console.error('base cell hint sync failed:', err);
            }
        })();
    }
}

/**
 * SupabaseSync.js가 힌트를 export/import 할 수 있도록 window에 유틸을 노출합니다.
 * - exportAllHints(): 로컬(roomHintById + roomBaseCellHints)을 서버 형식 배열로 변환
 * - applyHintsFromServer(hints): 서버 배열을 로컬 스토리지로 반영
 */
if (typeof window !== 'undefined') {
    window.AppHints = window.AppHints || {};

    window.AppHints.exportAllHints = function exportAllHints() {
        const out = [];
        // 1) 방 제목 워터마크
        try {
            const raw = localStorage.getItem(ROOM_HINTS_STORAGE_KEY);
            const obj = raw ? (JSON.parse(raw) || {}) : {};
            for (const rid in obj) {
                const text = String(obj[rid] ?? '');
                const roomId = String(rid || '').trim();
                if (!roomId || !text.trim()) continue;
                out.push({ id: `hint-room:${roomId}`, kind: 'room', roomId, text });
            }
        } catch (_) {
            // ignore
        }

        // 2) 셀별 기본 배정
        try {
            const raw = localStorage.getItem(ROOM_BASE_CELL_HINTS_KEY);
            const all = raw ? (JSON.parse(raw) || {}) : {};
            for (const rid in all) {
                const roomId = String(rid || '').trim();
                if (!roomId) continue;
                const roomMap = all[rid] || {};
                for (const k in roomMap) {
                    const text = String(roomMap[k] ?? '');
                    if (!text.trim()) continue;
                    // key: "dayIndex:slotId"
                    const m = String(k).match(/^(\d+):(.+)$/);
                    if (!m) continue;
                    const dayIndex = Number(m[1]);
                    const slotId = normalizePeriodKey_(m[2]);
                    if (!Number.isFinite(dayIndex) || !slotId) continue;
                    out.push({
                        id: `hint-cell:${roomId}:${dayIndex}:${slotId}`,
                        kind: 'cell',
                        roomId,
                        dayIndex,
                        slotId,
                        text,
                    });
                }
            }
        } catch (_) {
            // ignore
        }

        return out;
    };

    window.AppHints.applyHintsFromServer = function applyHintsFromServer(hints) {
        const arr = Array.isArray(hints) ? hints : [];
        const roomHints = {};
        const cellHints = {};

        for (const h of arr) {
            if (!h) continue;
            const kind = String(h.kind || '').trim();
            const roomId = String(h.roomId || '').trim();
            const text = String(h.text ?? '');
            if (!roomId || !text.trim()) continue;

            if (kind === 'room') {
                roomHints[roomId] = text;
                continue;
            }
            if (kind === 'cell') {
                const d = Number(h.dayIndex);
                const slotId = normalizePeriodKey_(h.slotId || '');
                if (!Number.isFinite(d) || d < 0 || d > 4 || !slotId) continue;
                if (!cellHints[roomId]) cellHints[roomId] = {};
                cellHints[roomId][`${d}:${slotId}`] = text;
            }
        }

        // 서버를 "공유 소스"로 보고, 로컬을 서버값으로 갱신합니다.
        // (현장 운영에서 여러 PC가 보이는 게 우선)
        try {
            localStorage.setItem(ROOM_HINTS_STORAGE_KEY, JSON.stringify(roomHints));
        } catch (_) {}
        try {
            localStorage.setItem(ROOM_BASE_CELL_HINTS_KEY, JSON.stringify(cellHints));
        } catch (_) {}
    };
}

// DOM 요소 참조
const elements = {
    // 상단 컨트롤
    prevWeekBtn: document.getElementById('prevWeek'),
    nextWeekBtn: document.getElementById('nextWeek'),
    weekSelector: document.getElementById('weekSelector'),
    goTodayBtn: document.getElementById('goToday'),
    viewWeekBtn: document.getElementById('viewWeekBtn'),
    viewMonthBtn: document.getElementById('viewMonthBtn'),
    viewMyReservationsBtn: document.getElementById('viewMyReservations'),
    bulkBaseHintBtn: document.getElementById('bulkBaseHintBtn'),
    serverConfigBtn: document.getElementById('serverConfigBtn'),
    syncToSheetsBtn: document.getElementById('syncToSheetsBtn'),
    syncFromSheetsBtn: document.getElementById('syncFromSheetsBtn'),
    
    // 탭 영역
    roomTabs: document.getElementById('roomTabs'),
    addRoomBtn: document.getElementById('addRoomBtn'),
    
    // 시간표(주)
    weekView: document.getElementById('weekView'),
    scheduleTable: document.getElementById('scheduleTable'),
    scheduleTitle: document.getElementById('scheduleTitle'),
    scheduleTitleText: document.getElementById('scheduleTitleText'),
    scheduleTitleHint: document.getElementById('scheduleTitleHint'),
    conflictBanner: document.getElementById('conflictBanner'),
    scheduleBody: document.getElementById('scheduleBody'),
    monday: document.getElementById('monday'),
    tuesday: document.getElementById('tuesday'),
    wednesday: document.getElementById('wednesday'),
    thursday: document.getElementById('thursday'),
    friday: document.getElementById('friday'),

    // 월간
    monthView: document.getElementById('monthView'),
    monthTitleText: document.getElementById('monthTitleText'),
    monthGrid: document.getElementById('monthGrid'),
    
    // 모달
    reservationModal: document.getElementById('reservationModal'),
    addRoomModal: document.getElementById('addRoomModal'),
    editRoomModal: document.getElementById('editRoomModal'),
    bulkHintModal: document.getElementById('bulkHintModal'),
    reservationForm: document.getElementById('reservationForm'),
    addRoomForm: document.getElementById('addRoomForm'),
    editRoomForm: document.getElementById('editRoomForm'),
    modalTitle: document.getElementById('modalTitle'),
    reservationId: document.getElementById('reservationId'),
    reservationDate: document.getElementById('reservationDate'),
    reservationPeriod: document.getElementById('reservationPeriod'),
    reservationRoomId: document.getElementById('reservationRoomId'),
    reservationName: document.getElementById('reservationName'),
    reservationClass: document.getElementById('reservationClass'),
    reservationPurpose: document.getElementById('reservationPurpose'),
    repeatOptions: document.getElementById('repeatOptions'),
    consecutiveSlotsList: document.getElementById('consecutiveSlotsList'),
    reservationRepeatWeeks: document.getElementById('reservationRepeatWeeks'),
    deleteReservationBtn: document.getElementById('deleteReservationBtn'),
    cancelModalBtn: document.getElementById('cancelModalBtn'),
    cancelRoomModalBtn: document.getElementById('cancelRoomModalBtn'),
    cancelEditRoomModalBtn: document.getElementById('cancelEditRoomModalBtn'),
    roomName: document.getElementById('roomName'),
    editRoomId: document.getElementById('editRoomId'),
    editRoomName: document.getElementById('editRoomName'),
    bulkDayChecks: document.getElementById('bulkDayChecks'),
    bulkSlotChecks: document.getElementById('bulkSlotChecks'),
    bulkHintText: document.getElementById('bulkHintText'),
    bulkPreview: document.getElementById('bulkPreview'),
    bulkPreviewBtn: document.getElementById('bulkPreviewBtn'),
    cancelBulkHintBtn: document.getElementById('cancelBulkHintBtn'),
    applyBulkHintBtn: document.getElementById('applyBulkHintBtn')
};

// 예약 수정/삭제 권한(비번 확인 완료된 예약 ID)
let authorizedReservationId = null;

/**
 * 수정/삭제 같은 보호된 작업에 대해 공통 비밀번호 확인
 * @param {string} actionLabel
 * @returns {boolean}
 */
function requireCommonPassword(actionLabel) {
    const input = prompt(`${actionLabel}하려면 비밀번호(4자리)를 입력하세요:\n(힌트: ${COMMON_PASSWORD_HINT})`);
    if (input === null) return false; // 취소
    if (input !== COMMON_PASSWORD) {
        alert('비밀번호가 올바르지 않습니다.');
        return false;
    }
    return true;
}

/**
 * 특별실별 예약 색상(투명도 포함)을 적용합니다.
 * - room 순서에 따라 색이 순환
 * - CSS 변수로 td 예약 셀 배경/글자색을 제어
 */
function applyRoomTheme(roomId) {
    if (!elements.scheduleTable) return;

    const idx = Math.max(0, AppState.rooms.findIndex(r => r.id === roomId));
    // 교표 팔레트(navy/green/pink) 계열 — 보라·크림 톤 회피
    const palette = [
        // [bg, fg, subFg]
        ['rgba(42, 45, 110, 0.18)', '#1e2154', 'rgba(30, 33, 84, 0.75)'],   // navy
        ['rgba(58, 155, 74, 0.20)', '#145224', 'rgba(20, 82, 36, 0.75)'],   // green
        ['rgba(232, 145, 163, 0.28)', '#6b2d3c', 'rgba(107, 45, 60, 0.75)'], // soft pink
        ['rgba(45, 122, 57, 0.16)', '#0f3d1a', 'rgba(15, 61, 26, 0.75)'],   // deep green
        ['rgba(91, 99, 168, 0.18)', '#1e2154', 'rgba(30, 33, 84, 0.75)'],   // soft navy
    ];

    const [bg, fg, subFg] = palette[idx % palette.length];
    elements.scheduleTable.style.setProperty('--reserved-bg', bg);
    elements.scheduleTable.style.setProperty('--reserved-fg', fg);
    elements.scheduleTable.style.setProperty('--reserved-sub-fg', subFg);
}

/**
 * 애플리케이션 초기화
 */
function init() {
    loadRooms();
    // 기본 특별실을 빠르게 연속 생성하면(같은 ms) ID가 겹칠 수 있어 중복을 정리합니다.
    // 중복 ID가 있으면 탭이 \"세트로 묶여\" 동작하는 것처럼 보입니다.
    Storage.ensureUniqueRoomIds();
    // 예약도 과거(Date.now 기반)에서 id가 겹치면 새 예약이 기존 예약을 덮어써서 \"삭제\"처럼 보일 수 있어 정리합니다.
    Storage.ensureUniqueReservationIds();
    loadRooms();
    loadReservations();

    // 고정 특별실(음악실/도서실/4층 회의실/1층 시청각실) 보장 + 중복 정리 + 예약 roomId 마이그레이션
    Storage.ensureFixedRooms?.();
    loadRooms();
    loadReservations();
    setupEventListeners();
    renderRoomTabs();
    updateWeekSelector();
    
    // 기본 특별실이 없으면 샘플 데이터 생성
    if (AppState.rooms.length === 0) {
        createDefaultRooms();
    }
    
    // 첫 번째 특별실 선택
    if (AppState.rooms.length > 0) {
        selectRoom(AppState.rooms[0].id);
    } else {
        renderSchedule();
    }

    // 서버 자동 동기화: 원격 데이터 적용 핸들러 등록 + 시작
    if (typeof SupabaseSync !== 'undefined') {
        SupabaseSync.setApplyRemote(async ({ rooms, reservations, hints }) => {
            // 서버 데이터 적용: \"그냥 덮어쓰기\"는 위험합니다.
            // - Sheets/Apps Script 특성상 date/period 타입이 흔들리거나
            // - 헤더/빈값 때문에 원격 객체가 불완전하게 내려오면
            // 로컬 정상 데이터가 \"사라진 것처럼\" 보일 수 있습니다.
            //
            // 정책:
            // - id 기준으로 병합하되,
            // - 같은 id 충돌 시 \"더 완전한 데이터\"를 우선하고,
            // - 서로 다른 슬롯(roomId/date/period)인데 id가 같다면 새 id를 부여해 데이터 유실을 막습니다.

            const localRooms = Storage.getRooms();
            const localRes = Storage.getReservations();

            const remoteRooms = Array.isArray(rooms) ? rooms : [];
            const remoteRes = Array.isArray(reservations) ? reservations : [];
            const remoteHints = Array.isArray(hints) ? hints : [];

            // 고정방 이름 기반으로 "원격 roomId -> canonical roomId" 매핑 생성
            // (원격에 같은 이름의 방이 다른 id로 존재하면 예약이 다른 방으로 보이거나 중복/유실이 발생할 수 있음)
            const fixedIdMap = {};
            if (Storage?.FIXED_ROOMS?.length) {
                const norm = (s) => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
                for (const f of Storage.FIXED_ROOMS) {
                    fixedIdMap[f.id] = f.id;
                    const nn = norm(f.name);
                    for (const rr of remoteRooms) {
                        if (!rr) continue;
                        if (norm(rr.name) === nn) {
                            const rid = String(rr.id || '').trim();
                            if (rid) fixedIdMap[rid] = f.id;
                        }
                    }
                    for (const lr of localRooms) {
                        if (!lr) continue;
                        if (norm(lr.name) === nn) {
                            const rid = String(lr.id || '').trim();
                            if (rid) fixedIdMap[rid] = f.id;
                        }
                    }
                }
            }

            const roomMap = new Map();
            for (const r of localRooms) {
                if (!r) continue;
                const id = String(r.id || '').trim();
                if (!id) continue;
                roomMap.set(id, r);
            }
            for (const r of remoteRooms) {
                if (!r) continue;
                const id = String(r.id || '').trim();
                if (!id) continue;
                // 방은 필드가 단순해서 원격 우선으로 덮어도 위험이 낮습니다.
                roomMap.set(id, r);
            }

            const normalizeResForMerge = (x) => {
                if (!x) return null;
                const out = { ...x };
                if (!out.roomId && out.roomID) out.roomId = out.roomID; // 호환
                if (!out.createdAt && out.createAt) out.createdAt = out.createAt; // 호환

                out.id = String(out.id || '').trim();
                out.roomId = String(out.roomId || '').trim();
                // 고정방 roomId는 canonical로 통합(merge 이전에 적용해야 중복 생성이 안 됨)
                if (fixedIdMap[out.roomId]) out.roomId = fixedIdMap[out.roomId];
                out.date = Storage?._normalizeDateISO ? Storage._normalizeDateISO(out.date) : String(out.date || '').trim();
                // 교시/슬롯(period)을 문자열 키로 정규화 (예: 1, "1" -> "1", "4E" -> "4E")
                out.period = normalizePeriodKey_(out.period);
                return out;
            };

            const quality = (r) => {
                if (!r) return 0;
                let q = 0;
                if (r.roomId) q++;
                if (r.date) q++;
                // 확장 슬롯(period가 문자열이어도) 존재하면 품질로 인정
                if (r.period != null && String(r.period).trim()) q++;
                if (r.name != null && String(r.name).trim()) q++;
                return q;
            };

            const getTs = (r) => {
                if (!r) return '';
                // 다양한 표기 흔들림에 대응 (서버/시트 헤더에 따라 키가 달라질 수 있음)
                const v =
                    r.updatedAt ?? r.updatedat ??
                    r.createdAt ?? r.createdat ??
                    r.createAt ?? r.createat ?? '';
                const s = String(v || '').trim();
                // ISO datetime은 앞 19자 정도면 비교 가능하지만, 여기선 문자열 비교(서버도 동일 방식)로 충분
                return s;
            };

            const sameSlot = (a, b) => {
                if (!a || !b) return false;
                return (
                    String(a.roomId || '').trim() === String(b.roomId || '').trim() &&
                    String(a.date || '').trim() === String(b.date || '').trim() &&
                    normalizePeriodKey_(a.period) === normalizePeriodKey_(b.period)
                );
            };

            const resMap = new Map();
            const addRes = (raw, prefer = 'local') => {
                const r = normalizeResForMerge(raw);
                if (!r) return;

                let id = r.id || '';
                if (!id) id = generateId('reservation');

                const existing = resMap.get(id);
                if (!existing) {
                    r.id = id;
                    resMap.set(id, r);
                    return;
                }

                // 같은 슬롯이면 품질/타임스탬프로 더 나은 쪽 선택
                if (sameSlot(existing, r)) {
                    const qe = quality(existing);
                    const qr = quality(r);
                    const te = getTs(existing);
                    const tr = getTs(r);

                    // 원격이 더 완전하거나 최신이면 교체, 아니면 유지
                    if (qr > qe || (qr === qe && tr && (!te || tr >= te))) {
                        r.id = id;
                        resMap.set(id, r);
                    } else if (prefer === 'remote' && qr === qe && !tr && !te) {
                        // 타임스탬프가 둘 다 없으면, 동률일 때만 remote 우선 옵션
                        r.id = id;
                        resMap.set(id, r);
                    }
                    return;
                }

                // 서로 다른 슬롯인데 id가 같으면 -> 데이터 유실 방지를 위해 새 id 부여
                let newId = id;
                while (resMap.has(newId)) {
                    newId = generateId('reservation');
                }
                r.id = newId;
                resMap.set(newId, r);
            };

            // 로컬 먼저 반영 후, 원격을 \"안전하게\" 덧씌움
            for (const r of localRes) addRes(r, 'local');
            for (const r of remoteRes) addRes(r, 'remote');

            Storage.saveRooms(Array.from(roomMap.values()));
            Storage.saveReservations(Array.from(resMap.values()));

            // 힌트(기본 배정/워터마크) 반영: 여러 PC/브라우저 공유
            if (typeof window !== 'undefined' && typeof window.AppHints?.applyHintsFromServer === 'function') {
                window.AppHints.applyHintsFromServer(remoteHints);
            }
            // 현재 선택된 방의 우측 제목 워터마크 즉시 갱신(서버 pull로 반영된 힌트가 바로 보이게)
            if (elements.scheduleTitleHint && AppState.currentRoomId) {
                elements.scheduleTitleHint.textContent = String(getRoomHint_(AppState.currentRoomId) || '');
            }
            // 최종적으로 고정방 강제 + 이름 중복 방 정리 + 예약 roomId 마이그레이션
            Storage.ensureFixedRooms?.();
            loadRooms();
            loadReservations();
            Storage.ensureUniqueRoomIds();
            Storage.ensureUniqueReservationIds();
            loadRooms();

            // 현재 선택 유지(없으면 첫 방)
            if (AppState.currentRoomId && AppState.rooms.some(r => r.id === AppState.currentRoomId)) {
                renderRoomTabs();
                renderSchedule();
            } else if (AppState.rooms.length > 0) {
                selectRoom(AppState.rooms[0].id);
            } else {
                AppState.currentRoomId = null;
                renderRoomTabs();
                renderSchedule();
            }
        });
        SupabaseSync.startAutoSync?.();
    }
}

/**
 * 기본 특별실 생성
 */
function createDefaultRooms() {
    // 요청: 고정 특별실을 기본으로 생성/보장
    Storage.ensureFixedRooms?.();
    loadRooms();
    renderRoomTabs();
    if (AppState.rooms.length > 0) selectRoom(AppState.rooms[0].id);
}

/**
 * 특별실 목록 로드
 */
function loadRooms() {
    AppState.rooms = Storage.getRooms();
}

/**
 * 예약 목록 로드
 */
function loadReservations() {
    AppState.reservations = Storage.getReservations();
}

/**
 * 이벤트 리스너 설정
 */
function setupEventListeners() {
    // 날짜 네비게이션 (주/월 모드에 따라 단위가 달라짐)
    elements.prevWeekBtn.addEventListener('click', () => navigateCalendar(-1));
    elements.nextWeekBtn.addEventListener('click', () => navigateCalendar(1));
    elements.weekSelector.addEventListener('change', (e) => {
        const selectedDate = new Date(e.target.value);
        if (!isNaN(selectedDate.getTime())) {
            AppState.currentWeek = selectedDate;
            refreshCalendarView();
        }
    });

    // 오늘이 포함된 주/월로 이동
    if (elements.goTodayBtn) {
        elements.goTodayBtn.addEventListener('click', () => {
            AppState.currentWeek = new Date();
            updateWeekSelector();
            refreshCalendarView();
        });
    }

    // 주/월 토글
    if (elements.viewWeekBtn) {
        elements.viewWeekBtn.addEventListener('click', () => setViewMode('week'));
    }
    if (elements.viewMonthBtn) {
        elements.viewMonthBtn.addEventListener('click', () => setViewMode('month'));
    }

    // 기본 배정 일괄입력
    if (elements.bulkBaseHintBtn) {
        elements.bulkBaseHintBtn.addEventListener('click', () => {
            if (!AppState.currentRoomId) {
                alert('먼저 특별실을 선택하세요.');
                return;
            }
            if (!requireCommonPassword('기본 배정 시간을 일괄 설정')) return;
            showBulkHintModal();
        });
    }
    
    // 특별실 추가
    elements.addRoomBtn.addEventListener('click', () => {
        showAddRoomModal();
    });
    
    // 내예약보기
    elements.viewMyReservationsBtn.addEventListener('click', showMyReservations);
    
    // 구글 스프레드시트 설정
    if (elements.serverConfigBtn) {
        // 서버 URL이 고정(잠금)이어도, 자동 저장/자동 불러오기 같은 옵션은 현장에서 조절할 수 있게
        // 설정 모달은 계속 열리도록 둡니다. (URL/연동 on/off는 모달에서 비활성화됨)
        elements.serverConfigBtn.addEventListener('click', () => {
            SupabaseSync.showConfigModal();
        });
    }
    
    // 구글 스프레드시트 동기화
    elements.syncToSheetsBtn.addEventListener('click', () => {
        SupabaseSync.syncToSheets();
    });

    // 구글 스프레드시트에서 불러오기
    if (elements.syncFromSheetsBtn) {
        elements.syncFromSheetsBtn.addEventListener('click', () => {
            SupabaseSync.syncFromSheets();
        });
    }
    
    // 모달 이벤트
    elements.cancelModalBtn.addEventListener('click', hideReservationModal);
    elements.cancelRoomModalBtn.addEventListener('click', hideAddRoomModal);
    elements.cancelEditRoomModalBtn.addEventListener('click', hideEditRoomModal);
    elements.reservationForm.addEventListener('submit', handleReservationSubmit);
    elements.addRoomForm.addEventListener('submit', handleAddRoomSubmit);
    elements.editRoomForm.addEventListener('submit', handleEditRoomSubmit);
    elements.deleteReservationBtn.addEventListener('click', handleDeleteReservation);

    if (elements.cancelBulkHintBtn) {
        elements.cancelBulkHintBtn.addEventListener('click', hideBulkHintModal);
    }
    if (elements.bulkPreviewBtn) {
        elements.bulkPreviewBtn.addEventListener('click', updateBulkPreview);
    }
    if (elements.applyBulkHintBtn) {
        elements.applyBulkHintBtn.addEventListener('click', applyBulkHints);
    }
    if (elements.bulkDayChecks) {
        elements.bulkDayChecks.addEventListener('change', updateBulkPreview);
    }
    if (elements.bulkSlotChecks) {
        elements.bulkSlotChecks.addEventListener('change', updateBulkPreview);
    }
    if (elements.bulkHintText) {
        elements.bulkHintText.addEventListener('input', updateBulkPreview);
    }
    
    // 모달 외부 클릭 시 닫기
    elements.reservationModal.addEventListener('click', (e) => {
        if (e.target === elements.reservationModal) {
            hideReservationModal();
        }
    });
    
    elements.addRoomModal.addEventListener('click', (e) => {
        if (e.target === elements.addRoomModal) {
            hideAddRoomModal();
        }
    });
    
    elements.editRoomModal.addEventListener('click', (e) => {
        if (e.target === elements.editRoomModal) {
            hideEditRoomModal();
        }
    });

    if (elements.bulkHintModal) {
        elements.bulkHintModal.addEventListener('click', (e) => {
            if (e.target === elements.bulkHintModal) {
                hideBulkHintModal();
            }
        });
    }

    // 학년군 시정표 접기/펼치기 (기본 접힘, 선택은 localStorage에 기억)
    setupGradeLegendToggle_();
}

const GRADE_LEGEND_COLLAPSED_KEY = 'gradeLegendCollapsed';

/**
 * 시정표 범례 접힘 상태를 버튼·ARIA·저장소에 맞춥니다.
 * @param {HTMLElement} legend
 * @param {HTMLButtonElement} toggleBtn
 * @param {boolean} collapsed
 */
function applyGradeLegendCollapsed_(legend, toggleBtn, collapsed) {
    legend.classList.toggle('is-collapsed', collapsed);
    toggleBtn.textContent = collapsed ? '펼치기' : '접기';
    toggleBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    try {
        localStorage.setItem(GRADE_LEGEND_COLLAPSED_KEY, collapsed ? '1' : '0');
    } catch (_) {
        // ignore
    }
}

/**
 * 시정표 범례 토글 초기화.
 * - 저장된 값이 없으면 기본 접힘(익숙한 사용자 화면 정리)
 * - 예약/배정 데이터와 무관
 */
function setupGradeLegendToggle_() {
    const legend = document.getElementById('gradeLegend');
    const legendToggle = document.getElementById('toggleGradeLegendBtn');
    if (!legend || !legendToggle) return;

    let collapsed = true;
    try {
        const saved = localStorage.getItem(GRADE_LEGEND_COLLAPSED_KEY);
        if (saved === '0') collapsed = false;
        else if (saved === '1') collapsed = true;
        // saved 없음 → 기본 접힘
    } catch (_) {
        collapsed = true;
    }
    applyGradeLegendCollapsed_(legend, legendToggle, collapsed);

    legendToggle.addEventListener('click', () => {
        applyGradeLegendCollapsed_(legend, legendToggle, !legend.classList.contains('is-collapsed'));
    });
}



/**
 * 특별실 삭제 요청 (비밀번호 확인)
 */
function requestDeleteRoom(room) {
    if (Storage?.isFixedRoomId?.(room?.id)) {
        alert('이 특별실은 고정 특별실이라 삭제할 수 없습니다.');
        return;
    }
    const password = prompt(`${room.name}을(를) 삭제하려면 비밀번호(4자리)를 입력하세요:\n(힌트: ${COMMON_PASSWORD_HINT})`);
    if (password === COMMON_PASSWORD) {
        if (confirm(`${room.name}을(를) 삭제하시겠습니까? 모든 예약도 함께 삭제됩니다.`)) {
            deleteRoom(room.id);
        }
    } else if (password !== null) {
        alert('비밀번호가 올바르지 않습니다.');
    }
}

// NOTE:
// - `deleteRoom()`은 아래쪽에 "고정방 방어 + 선택 상태 처리 + 서버 반영(자동)" 로직이 포함된 버전이 있습니다.
// - 과거 버전이 중복 정의되어 있어(동일 이름 함수 2개) 유지보수가 어렵고 버그 유발 가능성이 커서 제거합니다.

/**
 * 특별실 탭 렌더링
 */
function renderRoomTabs() {
    if (!elements.roomTabs) return;
    
    elements.roomTabs.innerHTML = '';
    
    AppState.rooms.forEach(room => {
        const tab = document.createElement('button');
        tab.className = `room-tab ${room.id === AppState.currentRoomId ? 'active' : ''}`;
        tab.textContent = room.name;
        tab.draggable = true;
        tab.dataset.roomId = room.id;
        
        // 클릭 시 특별실 선택
        tab.addEventListener('click', (e) => {
            e.stopPropagation();
            selectRoom(room.id);
        });
        
        // 드래그 시작
        tab.addEventListener('dragstart', (e) => {
            AppState.draggedRoom = room;
            e.dataTransfer.effectAllowed = 'move';
            tab.style.opacity = '0.5';
        });
        
        // 드래그 종료
        tab.addEventListener('dragend', (e) => {
            tab.style.opacity = '1';
            AppState.draggedRoom = null;
        });
        
        // 우클릭 시 수정/삭제 메뉴
        tab.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            showRoomContextMenu(e, room);
        });
        
        elements.roomTabs.appendChild(tab);
    });
}

/**
 * 특별실 컨텍스트 메뉴 표시
 */
function showRoomContextMenu(e, room) {
    const menu = document.createElement('div');
    menu.className = 'fixed bg-white border rounded shadow-lg z-50';
    menu.style.left = e.pageX + 'px';
    menu.style.top = e.pageY + 'px';

    const isFixed = Storage?.isFixedRoomId?.(room?.id);
    menu.innerHTML = `
        <button class="block w-full text-left px-4 py-2 ${isFixed ? 'text-gray-400 cursor-not-allowed' : 'hover:bg-gray-100'} edit-room-menu" data-room-id="${room.id}">
            이름 수정${isFixed ? ' (고정)' : ''}
        </button>
        <button class="block w-full text-left px-4 py-2 ${isFixed ? 'text-gray-400 cursor-not-allowed' : 'hover:bg-gray-100 text-red-600'} delete-room-menu" data-room-id="${room.id}">
            삭제${isFixed ? ' (고정)' : ''}
        </button>
        <button class="block w-full text-left px-4 py-2 hover:bg-gray-100 room-hint-menu" data-room-id="${room.id}">
            기본 배정 시간 표시 설정
        </button>
    `;
    
    document.body.appendChild(menu);
    
    menu.querySelector('.edit-room-menu').addEventListener('click', () => {
        if (isFixed) {
            alert('이 특별실은 고정 특별실이라 이름을 수정할 수 없습니다.');
        } else {
            showEditRoomModal(room);
        }
        document.body.removeChild(menu);
    });
    
    menu.querySelector('.delete-room-menu').addEventListener('click', () => {
        if (isFixed) {
            alert('이 특별실은 고정 특별실이라 삭제할 수 없습니다.');
        } else {
            requestDeleteRoom(room);
        }
        document.body.removeChild(menu);
    });

    menu.querySelector('.room-hint-menu').addEventListener('click', () => {
        // 고정방 포함: 표시 설정은 허용(삭제/이름변경과 달리 운영 편의를 위해 열어둠)
        if (!requireCommonPassword('기본 배정 시간 표시를 설정')) {
            document.body.removeChild(menu);
            return;
        }
        const cur = getRoomHint_(room.id) || '';
        const next = prompt(
            `${room.name} 우측 상단에 표시할 문구를 입력하세요.\n` +
            `- 여러 줄은 줄바꿈(\\n)으로 입력할 수 있습니다.\n` +
            `- 비우면 표시되지 않습니다.\n\n` +
            `예) 기본 배정: 월1~2, 수3\n`,
            cur
        );
        if (next !== null) {
            setRoomHint_(room.id, next);
            // 현재 선택된 방이면 즉시 반영
            if (elements.scheduleTitleHint && AppState.currentRoomId === room.id) {
                elements.scheduleTitleHint.textContent = String(getRoomHint_(room.id) || '');
            }
        }
        document.body.removeChild(menu);
    });
    
    // 메뉴 외부 클릭 시 닫기
    setTimeout(() => {
        const closeMenu = (e) => {
            if (!menu.contains(e.target)) {
                document.body.removeChild(menu);
                document.removeEventListener('click', closeMenu);
            }
        };
        document.addEventListener('click', closeMenu);
    }, 100);
}

/**
 * 특별실 선택
 */
function selectRoom(roomId) {
    AppState.currentRoomId = roomId;
    const room = AppState.rooms.find(r => r.id === roomId);
    const title = room ? `${room.name} 시간표` : '특별실을 선택하세요';
    // 신규 레이아웃: 좌측 제목 + 우측 워터마크
    if (elements.scheduleTitleText) {
        elements.scheduleTitleText.textContent = title;
    } else if (elements.scheduleTitle) {
        // 구형 HTML(혹시 모를 호환) fallback
        elements.scheduleTitle.textContent = title;
    }
    if (elements.scheduleTitleHint) {
        const hint = room ? getRoomHint_(room.id) : '';
        elements.scheduleTitleHint.textContent = String(hint || '');
    }
    applyRoomTheme(roomId);
    renderRoomTabs();
    refreshCalendarView();
}

/**
 * 특별실 삭제
 */
function deleteRoom(roomId) {
    if (Storage?.isFixedRoomId?.(roomId)) {
        alert('이 특별실은 고정 특별실이라 삭제할 수 없습니다.');
        return;
    }
    Storage.deleteRoom(roomId);
    loadRooms();
    loadReservations();
    
    if (AppState.currentRoomId === roomId) {
        AppState.currentRoomId = null;
        if (AppState.rooms.length > 0) {
            selectRoom(AppState.rooms[0].id);
        } else {
            renderSchedule();
        }
    } else {
        renderRoomTabs();
    }

    // 서버 반영(자동)
    if (typeof SupabaseSync !== 'undefined') {
        SupabaseSync.queueSave?.({ type: 'deleteRoom', id: roomId });
    }
}

/**
 * 주/월 보기 전환
 * @param {'week'|'month'} mode
 */
function setViewMode(mode) {
    AppState.viewMode = mode === 'month' ? 'month' : 'week';
    if (elements.viewWeekBtn) {
        elements.viewWeekBtn.classList.toggle('active', AppState.viewMode === 'week');
    }
    if (elements.viewMonthBtn) {
        elements.viewMonthBtn.classList.toggle('active', AppState.viewMode === 'month');
    }
    if (elements.weekView) {
        elements.weekView.classList.toggle('hidden', AppState.viewMode !== 'week');
    }
    if (elements.monthView) {
        elements.monthView.classList.toggle('hidden', AppState.viewMode !== 'month');
    }
    updateWeekSelector();
    refreshCalendarView();
}

/**
 * 현재 보기 모드에 맞춰 화면을 다시 그립니다.
 */
function refreshCalendarView() {
    if (AppState.viewMode === 'month') {
        renderMonthView();
    } else {
        renderSchedule();
    }
}

/**
 * 주/월 단위 네비게이션
 */
function navigateCalendar(direction) {
    if (AppState.viewMode === 'month') {
        AppState.currentWeek = addMonths(AppState.currentWeek, direction);
    } else {
        AppState.currentWeek = addWeeks(AppState.currentWeek, direction);
    }
    updateWeekSelector();
    refreshCalendarView();
}

/** @deprecated 호환용 별칭 */
function navigateWeek(direction) {
    navigateCalendar(direction);
}

/**
 * 주/월 선택 드롭다운 업데이트
 */
function updateWeekSelector() {
    if (!elements.weekSelector) return;
    elements.weekSelector.innerHTML = '';

    if (AppState.viewMode === 'month') {
        for (let i = -3; i <= 3; i++) {
            const monthDate = addMonths(AppState.currentWeek, i);
            const option = document.createElement('option');
            // 해당 월 1일을 값으로 사용
            option.value = formatDateISO(new Date(monthDate.getFullYear(), monthDate.getMonth(), 1));
            option.textContent = formatMonthTitle(monthDate);
            if (i === 0) option.selected = true;
            elements.weekSelector.appendChild(option);
        }
        return;
    }

    // 현재 주 기준으로 앞뒤 4주씩 생성
    for (let i = -4; i <= 4; i++) {
        const weekDate = addWeeks(AppState.currentWeek, i);
        const option = document.createElement('option');
        option.value = weekDate.toISOString().split('T')[0];
        option.textContent = formatWeekRange(weekDate);
        if (i === 0) option.selected = true;
        elements.weekSelector.appendChild(option);
    }
}

/**
 * 같은 날·같은 방에서 시간이 겹치는 예약 슬롯을 찾습니다.
 * (서로 다른 period 키라도 start/end가 겹치면 충돌)
 * @returns {Map<string, Set<string>>} dateStr -> Set<slotId>
 */
function findTimeConflicts_(roomId, weekDays) {
    const conflictByDate = new Map();
    if (!roomId) return conflictByDate;

    for (const day of weekDays) {
        const dateStr = formatDateISO(day);
        const occupied = [];
        for (const slot of SCHEDULE_SLOTS) {
            if (slot.startMin == null || slot.endMin == null) continue;
            const res = getReservationForSlot_(roomId, dateStr, slot.id);
            if (!res) continue;
            occupied.push({
                slotId: slot.id,
                startMin: slot.startMin,
                endMin: slot.endMin,
                name: String(res.name || '').trim().toLowerCase(),
                id: res.id,
            });
        }

        const conflictIds = new Set();
        for (let i = 0; i < occupied.length; i++) {
            for (let j = i + 1; j < occupied.length; j++) {
                const a = occupied[i];
                const b = occupied[j];
                const overlaps = a.startMin < b.endMin && b.startMin < a.endMin;
                if (!overlaps) continue;
                // 동일 예약이 legacy fallback으로 두 슬롯에 보이는 경우는 제외
                if (a.id && b.id && a.id === b.id) continue;
                conflictIds.add(a.slotId);
                conflictIds.add(b.slotId);
            }
        }

        // 같은 슬롯에 로컬상 중복 건이 있으면(이론상 UNIQUE지만 로컬 꼬임 대비) 표시
        const byPeriod = new Map();
        for (const r of AppState.reservations) {
            if (!r || String(r.roomId) !== String(roomId)) continue;
            if (String(r.date) !== dateStr) continue;
            const p = normalizePeriodKey_(r.period);
            if (!byPeriod.has(p)) byPeriod.set(p, []);
            byPeriod.get(p).push(r);
        }
        for (const [p, list] of byPeriod) {
            if (list.length > 1) conflictIds.add(p);
        }

        if (conflictIds.size > 0) {
            conflictByDate.set(dateStr, conflictIds);
        }
    }
    return conflictByDate;
}

/**
 * 시간표 렌더링
 */
// 6교시 이후(7~10교시)는 실사용 빈도가 낮아 기본적으로 접어둡니다.
const EXTRA_PERIOD_IDS = ['7', '8', '9', '10'];
const EXTRA_PERIODS_EXPANDED_KEY = 'extraPeriodsExpanded';

function isExtraPeriodsExpanded_() {
    try {
        return localStorage.getItem(EXTRA_PERIODS_EXPANDED_KEY) === '1';
    } catch (_) {
        return false;
    }
}

function setExtraPeriodsExpanded_(expanded) {
    try {
        localStorage.setItem(EXTRA_PERIODS_EXPANDED_KEY, expanded ? '1' : '0');
    } catch (_) {
        // ignore
    }
}

function countExtraPeriodReservations_(roomId, weekDays) {
    let count = 0;
    for (const day of weekDays) {
        const dateStr = formatDateISO(day);
        for (const slotId of EXTRA_PERIOD_IDS) {
            if (getReservationForSlot_(roomId, dateStr, slotId)) count++;
        }
    }
    return count;
}

function renderSchedule() {
    if (AppState.viewMode === 'month') {
        renderMonthView();
        return;
    }

    if (!AppState.currentRoomId) {
        if (elements.scheduleTitleText) elements.scheduleTitleText.textContent = '특별실을 선택하세요';
        if (elements.scheduleTitleHint) elements.scheduleTitleHint.textContent = '';
        if (elements.conflictBanner) {
            elements.conflictBanner.classList.add('hidden');
            elements.conflictBanner.textContent = '';
        }
        elements.scheduleBody.innerHTML = '<tr><td colspan="6" class="text-center p-8 text-gray-500">특별실을 선택해주세요</td></tr>';
        return;
    }

    const weekDays = getWeekDays(AppState.currentWeek);
    const conflicts = findTimeConflicts_(AppState.currentRoomId, weekDays);

    // 충돌 배너
    if (elements.conflictBanner) {
        let conflictCount = 0;
        for (const set of conflicts.values()) conflictCount += set.size;
        if (conflictCount > 0) {
            elements.conflictBanner.classList.remove('hidden');
            elements.conflictBanner.textContent =
                `이 주에 시간이 겹치거나 중복된 예약 칸이 ${conflictCount}개 있습니다. 주황색으로 표시된 칸을 확인해 주세요.`;
        } else {
            elements.conflictBanner.classList.add('hidden');
            elements.conflictBanner.textContent = '';
        }
    }

    // 요일 헤더 업데이트
    const dayNames = ['월', '화', '수', '목', '금'];
    const headers = [elements.monday, elements.tuesday, elements.wednesday, elements.thursday, elements.friday];

    weekDays.forEach((day, index) => {
        headers[index].textContent = `${dayNames[index]} (${formatDate(day)})`;
    });

    // 시간표 본문 생성
    elements.scheduleBody.innerHTML = '';

    const expanded = isExtraPeriodsExpanded_();

    for (const slot of SCHEDULE_SLOTS) {
        const slotId = slot.id;

        if (EXTRA_PERIOD_IDS.includes(slotId) && !expanded) {
            continue; // 접힌 상태: 개별 행 대신 아래 토글 행 하나로 대체
        }
        const row = document.createElement('tr');
        const gradeClass = slot.gradeGroup && slot.gradeGroup !== 'all' ? `grade-${slot.gradeGroup}` : '';
        const kindClass = slot.kind === 'lunch' ? 'kind-lunch' : (slot.kind === 'period5' ? 'kind-period5' : '');
        row.className = `slot-row ${gradeClass} ${kindClass}`.trim();
        
        // 교시 번호 셀
        const periodCell = document.createElement('td');
        periodCell.className = 'period-label-cell period-number';
        periodCell.innerHTML = `
            <div>${escapeHtml(slot.label)}</div>
            ${slot.time ? `<div class="period-time">${escapeHtml(slot.time)}</div>` : ''}
            ${slot.note ? `<div class="period-note">${escapeHtml(slot.note)}</div>` : ''}
        `;
        row.appendChild(periodCell);
        
        // 각 요일별 셀 생성
        weekDays.forEach((day, dayIndex) => {
            const cell = document.createElement('td');
            cell.className = 'schedule-cell';
            
            const dateStr = formatDateISO(day);
            const reservation = getReservationForSlot_(AppState.currentRoomId, dateStr, slotId);
            const baseHintText = getBaseCellHint_(AppState.currentRoomId, dayIndex, slotId);
            const baseHintHtml = baseHintText ? `<div class="cell-base-hint">${escapeHtml(baseHintText)}</div>` : '';
            const isConflict = conflicts.get(dateStr)?.has(slotId);
            if (isConflict) cell.classList.add('conflict');

            // 셀 우클릭: 기본 배정 시간(=기본 타임테이블) 설정
            cell.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                if (!requireCommonPassword('기본 배정 시간을 설정')) return;
                const cur = getBaseCellHint_(AppState.currentRoomId, dayIndex, slotId) || '';
                const slotMeta = getSlotMeta_(slotId);
                const next = prompt(
                    `[기본 배정 시간 설정]\n` +
                    `- 특별실: ${(AppState.rooms.find(r => r.id === AppState.currentRoomId)?.name) || ''}\n` +
                    `- 요일: ${['월','화','수','목','금'][dayIndex]}\n` +
                    `- 슬롯: ${slotMeta.label}${slotMeta.time ? ` (${slotMeta.time})` : ''}\n\n` +
                    `입력한 문구가 해당 셀에 옅게 표시됩니다.\n` +
                    `비우면(공백) 삭제됩니다.`,
                    cur
                );
                if (next === null) return;
                setBaseCellHint_(AppState.currentRoomId, dayIndex, slotId, next);
                renderSchedule(); // 즉시 반영
            });
            
            // 드래그앤드롭 이벤트
            cell.addEventListener('dragover', (e) => {
                e.preventDefault();
                if (AppState.draggedRoom || AppState.draggedReservation) {
                    cell.classList.add('drag-over');
                }
            });

            cell.addEventListener('dragleave', () => {
                cell.classList.remove('drag-over');
            });

            cell.addEventListener('drop', (e) => {
                e.preventDefault();
                cell.classList.remove('drag-over');

                // 예약 칸을 끌어다 놓은 경우: 같은 방 안에서 날짜/교시 이동
                if (AppState.draggedReservation) {
                    const dragged = AppState.draggedReservation;
                    AppState.draggedReservation = null;

                    const samePlace = dragged.roomId === AppState.currentRoomId &&
                        dragged.date === dateStr &&
                        normalizePeriodKey_(dragged.period) === normalizePeriodKey_(slotId);
                    if (samePlace) return; // 원래 자리에 놓으면 아무 것도 안 함

                    const existing = getReservationForSlot_(AppState.currentRoomId, dateStr, slotId);
                    if (existing && existing.id !== dragged.id) {
                        alert('이미 예약이 있는 시간입니다.');
                        return;
                    }
                    if (!requireCommonPassword('예약을 이동')) return;

                    const updated = Storage.updateReservation(dragged.id, {
                        roomId: AppState.currentRoomId,
                        date: dateStr,
                        period: slotId
                    });
                    if (typeof SupabaseSync !== 'undefined' && updated) {
                        SupabaseSync.queueSave?.({ type: 'upsertReservation', id: updated.id, data: updated });
                    }
                    loadReservations();
                    renderSchedule();
                    return;
                }

                if (AppState.draggedRoom) {
                    const targetRoomId = AppState.draggedRoom.id;
                    AppState.draggedRoom = null;

                    // 드롭 대상 특별실에 이미 같은 시간 예약이 있으면 중복 생성 대신 수정 모달로 안내
                    const existing = getReservationForSlot_(targetRoomId, dateStr, slotId);
                    if (existing) {
                        if (!requireCommonPassword('예약을 수정/삭제')) return;
                        authorizedReservationId = existing.id;
                        showReservationModal(existing);
                    } else {
                        showReservationModal(null, dateStr, slotId, targetRoomId);
                    }
                }
            });

            if (reservation) {
                // 예약이 있는 경우
                cell.classList.add('reserved', 'status-default');
                cell.draggable = true;
                cell.innerHTML = `
                    <div class="reservation-content">
                        <div class="flex items-center gap-1">
                            <span class="text-yellow-500 text-lg">★</span>
                            <div class="reservation-name">${escapeHtml(reservation.name)}</div>
                        </div>
                        ${reservation.class ? `<div class="reservation-class">${escapeHtml(reservation.class)}</div>` : ''}
                    </div>
                    ${baseHintHtml}
                `;
                cell.addEventListener('dragstart', (e) => {
                    AppState.draggedReservation = reservation;
                    e.dataTransfer.effectAllowed = 'move';
                    cell.style.opacity = '0.5';
                });
                cell.addEventListener('dragend', () => {
                    cell.style.opacity = '1';
                    AppState.draggedReservation = null;
                });
                cell.addEventListener('click', () => {
                    // 수정/삭제는 공통 비밀번호 필요
                    if (!requireCommonPassword('예약을 수정/삭제')) return;
                    authorizedReservationId = reservation.id;
                    showReservationModal(reservation);
                });
            } else {
                // 빈 칸인 경우
                authorizedReservationId = null;
                // 기본 배정 문구만 표시(예약이 없어도 셀 안에 보이게)
                if (baseHintHtml) cell.innerHTML = baseHintHtml;
                cell.addEventListener('click', () => showReservationModal(null, dateStr, slotId, AppState.currentRoomId));
            }
            
            row.appendChild(cell);
        });

        elements.scheduleBody.appendChild(row);
    }

    // 6교시 이후 펼치기/접기 토글 행
    const toggleRow = document.createElement('tr');
    const toggleCell = document.createElement('td');
    toggleCell.colSpan = 6;
    toggleCell.className = 'border p-2 text-center extra-periods-toggle';

    if (expanded) {
        toggleCell.textContent = '▲ 6교시 이후 접기';
    } else {
        const hiddenCount = countExtraPeriodReservations_(AppState.currentRoomId, weekDays);
        toggleCell.textContent = hiddenCount > 0
            ? `▼ 6교시 이후 펼치기 (숨겨진 예약 ${hiddenCount}건)`
            : '▼ 6교시 이후 펼치기';
    }
    toggleCell.addEventListener('click', () => {
        setExtraPeriodsExpanded_(!expanded);
        renderSchedule();
    });
    toggleRow.appendChild(toggleCell);
    elements.scheduleBody.appendChild(toggleRow);
}

/**
 * 월간 예약 현황 렌더링 (선택 특별실 기준, 예약 건수만 표시)
 * - 예약/배정 데이터는 읽기만 하고 수정하지 않습니다.
 */
function renderMonthView() {
    if (!elements.monthGrid) return;

    const room = AppState.rooms.find(r => r.id === AppState.currentRoomId);
    if (elements.monthTitleText) {
        elements.monthTitleText.textContent = room
            ? `${room.name} · ${formatMonthTitle(AppState.currentWeek)}`
            : formatMonthTitle(AppState.currentWeek);
    }

    const cells = getMonthCalendarCells(AppState.currentWeek);
    const todayISO = formatDateISO(new Date());
    const dow = ['월', '화', '수', '목', '금', '토', '일'];

    elements.monthGrid.innerHTML = '';
    for (const label of dow) {
        const el = document.createElement('div');
        el.className = 'month-dow';
        el.textContent = label;
        elements.monthGrid.appendChild(el);
    }

    for (const cell of cells) {
        const div = document.createElement('div');
        if (!cell.date) {
            div.className = 'month-cell is-empty';
            elements.monthGrid.appendChild(div);
            continue;
        }

        const dateStr = formatDateISO(cell.date);
        const dowIdx = cell.date.getDay(); // 0=일
        const isWeekend = dowIdx === 0 || dowIdx === 6;
        let count = 0;
        if (AppState.currentRoomId) {
            count = AppState.reservations.filter(r =>
                r && String(r.roomId) === String(AppState.currentRoomId) && String(r.date) === dateStr
            ).length;
        }

        div.className = 'month-cell';
        if (dateStr === todayISO) div.classList.add('is-today');
        if (isWeekend) div.classList.add('is-weekend');
        div.innerHTML = `
            <div class="month-day-num">${cell.date.getDate()}</div>
            <div class="month-count ${count === 0 ? 'is-zero' : ''}">${count > 0 ? `예약 ${count}건` : '—'}</div>
        `;

        if (!isWeekend) {
            div.addEventListener('click', () => {
                AppState.currentWeek = cell.date;
                setViewMode('week');
            });
        }

        elements.monthGrid.appendChild(div);
    }
}

/**
 * 일괄입력 모달: 슬롯 체크박스 채우기
 */
function populateBulkSlotChecks_() {
    if (!elements.bulkSlotChecks) return;
    elements.bulkSlotChecks.innerHTML = '';
    for (const slot of SCHEDULE_SLOTS) {
        if (EXTRA_PERIOD_IDS.includes(slot.id)) continue; // 일괄입력은 주요 시정표만
        const label = document.createElement('label');
        label.innerHTML = `
            <input type="checkbox" value="${escapeHtml(slot.id)}">
            <span>${escapeHtml(slot.label)}${slot.time ? ` (${escapeHtml(slot.time)})` : ''}</span>
        `;
        elements.bulkSlotChecks.appendChild(label);
    }
}

function getBulkSelection_() {
    const days = elements.bulkDayChecks
        ? Array.from(elements.bulkDayChecks.querySelectorAll('input:checked')).map(el => Number(el.value))
        : [];
    const slots = elements.bulkSlotChecks
        ? Array.from(elements.bulkSlotChecks.querySelectorAll('input:checked')).map(el => el.value)
        : [];
    const text = elements.bulkHintText ? String(elements.bulkHintText.value || '') : '';
    return { days, slots, text };
}

function showBulkHintModal() {
    if (!elements.bulkHintModal) return;
    populateBulkSlotChecks_();
    if (elements.bulkHintText) elements.bulkHintText.value = '';
    // 요일은 기본 전체 선택 유지
    updateBulkPreview();
    elements.bulkHintModal.classList.add('show');
}

function hideBulkHintModal() {
    if (!elements.bulkHintModal) return;
    elements.bulkHintModal.classList.remove('show');
}

/**
 * 적용 전 미리보기 — 어떤 칸이 바뀌는지 나열
 */
function updateBulkPreview() {
    if (!elements.bulkPreview) return;
    const { days, slots, text } = getBulkSelection_();
    const dayNames = ['월', '화', '수', '목', '금'];
    if (!days.length || !slots.length) {
        elements.bulkPreview.textContent = '요일과 교시를 하나 이상 선택하세요.';
        return;
    }
    const action = text.trim() ? `문구 「${text.trim()}」로 설정` : '기본 배정 삭제(비움)';
    const lines = [];
    lines.push(`특별실: ${(AppState.rooms.find(r => r.id === AppState.currentRoomId)?.name) || '-'}`);
    lines.push(`동작: ${action}`);
    lines.push(`대상 ${days.length * slots.length}칸:`);
    for (const d of days) {
        for (const s of slots) {
            const meta = getSlotMeta_(s);
            const cur = getBaseCellHint_(AppState.currentRoomId, d, s) || '(없음)';
            lines.push(`· ${dayNames[d]} ${meta.label}  ← 현재: ${cur}`);
        }
    }
    elements.bulkPreview.innerHTML = lines.map((line, i) => {
        if (i < 3) return `<div class="bulk-preview-item"><strong>${escapeHtml(line)}</strong></div>`;
        return `<div class="bulk-preview-item">${escapeHtml(line)}</div>`;
    }).join('');
}

/**
 * 미리보기 확인 후 기본 배정 힌트만 일괄 적용 (예약 데이터는 변경하지 않음)
 */
function applyBulkHints() {
    const { days, slots, text } = getBulkSelection_();
    if (!AppState.currentRoomId) {
        alert('특별실을 선택하세요.');
        return;
    }
    if (!days.length || !slots.length) {
        alert('요일과 교시를 선택하세요.');
        return;
    }
    const count = days.length * slots.length;
    const action = text.trim() ? '설정' : '삭제';
    if (!confirm(`미리보기의 ${count}칸에 기본 배정을 ${action}할까요?\n(예약 데이터는 변경되지 않습니다.)`)) {
        return;
    }
    for (const d of days) {
        for (const s of slots) {
            setBaseCellHint_(AppState.currentRoomId, d, s, text);
        }
    }
    hideBulkHintModal();
    renderSchedule();
    alert(`${count}칸의 기본 배정 표시를 반영했습니다.`);
}

/**
 * "연속 교시" 체크박스 목록을 채웁니다.
 * - 같은 날의 다른 슬롯(점심 제외, 시작 슬롯 제외)을 보여주고, 체크된 것만 함께 예약합니다.
 * - 4/5교시처럼 학교급별로 갈라지는 슬롯도 그대로 보여줘서 교사가 자기 학급에 맞는 슬롯을 직접 고르게 합니다.
 */
function renderConsecutiveSlotOptions_(startSlotId) {
    if (!elements.consecutiveSlotsList) return;
    elements.consecutiveSlotsList.innerHTML = '';
    const startKey = normalizePeriodKey_(startSlotId);

    SCHEDULE_SLOTS.forEach(slot => {
        if (slot.id === startKey) return;
        if (slot.id.startsWith('LUNCH_')) return;

        const label = document.createElement('label');
        label.className = 'inline-flex items-center gap-1 px-2 py-1 border rounded text-xs cursor-pointer';
        label.innerHTML = `
            <input type="checkbox" value="${escapeHtml(slot.id)}" class="consecutive-slot-checkbox">
            <span>${escapeHtml(slot.label)}</span>
        `;
        elements.consecutiveSlotsList.appendChild(label);
    });
}

function getSelectedConsecutiveSlotIds_() {
    if (!elements.consecutiveSlotsList) return [];
    return Array.from(elements.consecutiveSlotsList.querySelectorAll('.consecutive-slot-checkbox:checked')).map(el => el.value);
}

/**
 * 예약 모달 표시
 */
function showReservationModal(reservation, date = null, period = null, roomId = null) {
    if (reservation) {
        // 수정 모드: 연속/반복 설정은 새 예약 생성 시에만 의미가 있으므로 숨김
        elements.modalTitle.textContent = '예약 수정';
        elements.reservationId.value = reservation.id;
        elements.reservationDate.value = reservation.date;
        elements.reservationPeriod.value = reservation.period;
        elements.reservationRoomId.value = reservation.roomId;
        elements.reservationName.value = reservation.name || '';
        elements.reservationClass.value = reservation.class || '';
        elements.reservationPurpose.value = reservation.purpose || '';
        elements.deleteReservationBtn.classList.remove('hidden');
        if (elements.repeatOptions) elements.repeatOptions.classList.add('hidden');
    } else {
        // 생성 모드
        elements.modalTitle.textContent = '예약하기';
        authorizedReservationId = null;
        elements.reservationId.value = '';
        elements.reservationDate.value = date;
        elements.reservationPeriod.value = period;
        elements.reservationRoomId.value = roomId;
        elements.reservationName.value = '';
        elements.reservationClass.value = '';
        elements.reservationPurpose.value = '';
        elements.deleteReservationBtn.classList.add('hidden');
        if (elements.repeatOptions) elements.repeatOptions.classList.remove('hidden');
        if (elements.reservationRepeatWeeks) elements.reservationRepeatWeeks.value = '1';
        renderConsecutiveSlotOptions_(period);
    }

    elements.reservationModal.classList.add('show');
}

/**
 * 예약 모달 숨기기
 */
function hideReservationModal() {
    elements.reservationModal.classList.remove('show');
    elements.reservationForm.reset();
    authorizedReservationId = null;
}

/**
 * 연속/반복 예약을 포함해 실제로 예약을 생성해야 할 (date, slotId) 목록을 계산합니다.
 * @returns {{date:string, period:string}[]}
 */
function buildRepeatTargets_(baseDate, basePeriod) {
    const slotIds = [basePeriod, ...getSelectedConsecutiveSlotIds_()];

    let weeks = parseInt(elements.reservationRepeatWeeks?.value, 10);
    if (!Number.isFinite(weeks) || weeks < 1) weeks = 1;
    weeks = Math.min(weeks, 20);

    const targets = [];
    for (let w = 0; w < weeks; w++) {
        const d = w === 0 ? parseDateISO(baseDate) : addWeeks(parseDateISO(baseDate), w);
        const dateStr = formatDateISO(d);
        for (const slotId of slotIds) {
            targets.push({ date: dateStr, period: slotId });
        }
    }
    return targets;
}

/**
 * 예약 제출 처리
 */
function handleReservationSubmit(e) {
    e.preventDefault();

    const reservationId = elements.reservationId.value;
    const roomId = elements.reservationRoomId.value;
    const name = elements.reservationName.value.trim();
    const klass = elements.reservationClass.value.trim();
    const purpose = elements.reservationPurpose.value.trim();

    if (reservationId) {
        // 수정은 공통 비밀번호 확인 필요 (우회 방지)
        if (authorizedReservationId !== reservationId) {
            if (!requireCommonPassword('예약을 수정')) return;
            authorizedReservationId = reservationId;
        }
        const reservationData = {
            roomId,
            date: elements.reservationDate.value,
            period: elements.reservationPeriod.value,
            name, class: klass, purpose,
            status: 'default'
        };
        // 수정
        const updated = Storage.updateReservation(reservationId, reservationData);
        // 서버 반영(자동)
        if (typeof SupabaseSync !== 'undefined' && updated) {
            SupabaseSync.queueSave?.({ type: 'upsertReservation', id: updated.id, data: updated });
        }
    } else {
        // 생성(연속 교시/매주 반복 선택 시 여러 건을 한 번에 생성)
        const targets = buildRepeatTargets_(elements.reservationDate.value, elements.reservationPeriod.value);
        let createdCount = 0;
        const skipped = [];

        for (const t of targets) {
            const existing = getReservationForSlot_(roomId, t.date, t.period);
            if (existing) {
                skipped.push(t);
                continue;
            }
            const created = Storage.addReservation({ roomId, date: t.date, period: t.period, name, class: klass, purpose, status: 'default' });
            if (typeof SupabaseSync !== 'undefined' && created) {
                SupabaseSync.queueSave?.({ type: 'upsertReservation', id: created.id, data: created });
            }
            createdCount++;
        }

        if (targets.length > 1) {
            let msg = `${createdCount}건 예약 완료`;
            if (skipped.length > 0) {
                const preview = skipped.slice(0, 5).map(t => `${t.date} ${getSlotMeta_(t.period).label}`).join(', ');
                msg += `\n이미 예약되어 건너뜀: ${skipped.length}건${preview ? ` (${preview}${skipped.length > 5 ? ' 외' : ''})` : ''}`;
            }
            alert(msg);
        }
    }

    loadReservations();
    renderSchedule();
    hideReservationModal();
}

/**
 * 예약 삭제 처리
 */
function handleDeleteReservation() {
    const reservationId = elements.reservationId.value;
    if (!reservationId) return;
    // 삭제는 공통 비밀번호 확인 필요 (우회 방지)
    if (authorizedReservationId !== reservationId) {
        if (!requireCommonPassword('예약을 삭제')) return;
        authorizedReservationId = reservationId;
    }
    if (confirm('예약을 삭제하시겠습니까?')) {
        Storage.deleteReservation(reservationId);
        // 서버 반영(자동)
        if (typeof SupabaseSync !== 'undefined') {
            SupabaseSync.queueSave?.({ type: 'deleteReservation', id: reservationId });
        }
        loadReservations();
        renderSchedule();
        hideReservationModal();
    }
}

/**
 * 특별실 추가 모달 표시
 */
function showAddRoomModal() {
    elements.roomName.value = '';
    elements.addRoomModal.classList.add('show');
}

/**
 * 특별실 추가 모달 숨기기
 */
function hideAddRoomModal() {
    elements.addRoomModal.classList.remove('show');
    elements.addRoomForm.reset();
}

/**
 * 특별실 추가 제출 처리
 */
function handleAddRoomSubmit(e) {
    e.preventDefault();
    
    const roomName = elements.roomName.value.trim();
    if (roomName) {
        const newRoom = Storage.addRoom(roomName);
        loadRooms();
        renderRoomTabs();
        selectRoom(newRoom.id);
        hideAddRoomModal();

        // 서버 반영(자동)
        if (typeof SupabaseSync !== 'undefined' && newRoom) {
            SupabaseSync.queueSave?.({ type: 'upsertRoom', id: newRoom.id, data: newRoom });
        }
    }
}

/**
 * 특별실 수정 모달 표시
 */
function showEditRoomModal(room) {
    if (Storage?.isFixedRoomId?.(room?.id)) {
        alert('이 특별실은 고정 특별실이라 이름을 수정할 수 없습니다.');
        return;
    }
    elements.editRoomId.value = room.id;
    elements.editRoomName.value = room.name;
    elements.editRoomModal.classList.add('show');
}

/**
 * 특별실 수정 모달 숨기기
 */
function hideEditRoomModal() {
    elements.editRoomModal.classList.remove('show');
    elements.editRoomForm.reset();
}

/**
 * 특별실 수정 제출 처리
 */
function handleEditRoomSubmit(e) {
    e.preventDefault();
    
    const roomId = elements.editRoomId.value;
    const newName = elements.editRoomName.value.trim();
    
    if (roomId && newName) {
        const updated = Storage.updateRoom(roomId, newName);
        loadRooms(); // AppState.rooms 업데이트
        renderRoomTabs();
        renderSchedule(); // 시간표 다시 렌더링
        hideEditRoomModal();

        // 서버 반영(자동)
        if (typeof SupabaseSync !== 'undefined' && updated) {
            SupabaseSync.queueSave?.({ type: 'upsertRoom', id: updated.id, data: updated });
        }
    }
}

/**
 * 내예약보기 모달 표시
 */
function showMyReservations() {
    const reservations = Storage.getReservations();
    const rooms = Storage.getRooms();
    
    // 예약자명 입력 받기
    const userName = prompt('예약자명을 입력하세요:');
    if (!userName || !userName.trim()) {
        return;
    }
    
    // 해당 사용자의 예약 필터링
    const myReservations = reservations.filter(res => 
        res.name && res.name.trim().toLowerCase() === userName.trim().toLowerCase()
    );
    
    if (myReservations.length === 0) {
        alert(`${userName}님의 예약이 없습니다.`);
        return;
    }
    
    // 모달 생성
    const modal = document.createElement('div');
    modal.className = 'fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50';
    modal.innerHTML = `
        <div class="bg-white rounded-lg p-6 w-full max-w-2xl mx-4 max-h-[80vh] overflow-y-auto">
            <h2 class="text-xl font-bold mb-4">${userName}님의 예약 목록</h2>
            <div class="space-y-2">
                ${myReservations.map(res => {
                    const room = rooms.find(r => r.id === res.roomId);
                    const date = parseDateISO(res.date);
                    const slot = getSlotMeta_(res.period);
                    
                    return `
                        <div class="border rounded p-3 hover:bg-gray-50">
                            <div class="flex justify-between items-start">
                                <div>
                                    <div class="font-semibold">${room ? room.name : '알 수 없음'}</div>
                                    <div class="text-sm text-gray-600">
                                        ${formatDate(date)} ${escapeHtml(slot.label)}${slot.time ? ` <span class="opacity-70">(${escapeHtml(slot.time)})</span>` : ''}
                                        ${res.class ? ` | ${res.class}` : ''}
                                    </div>
                                    ${res.purpose ? `<div class="text-sm text-gray-500 mt-1">${escapeHtml(res.purpose)}</div>` : ''}
                                </div>
                                <div class="flex items-center gap-2">
                                    <button class="px-2 py-1 bg-blue-500 text-white text-xs rounded hover:bg-blue-600" 
                                            data-reservation-id="${res.id}">
                                        보기
                                    </button>
                                </div>
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
            <div class="mt-4 flex justify-end">
                <button id="closeMyReservationsBtn" class="px-4 py-2 bg-gray-300 rounded hover:bg-gray-400">
                    닫기
                </button>
            </div>
        </div>
    `;
    
    document.body.appendChild(modal);
    
    // 닫기 버튼
    modal.querySelector('#closeMyReservationsBtn').addEventListener('click', () => {
        document.body.removeChild(modal);
    });
    
    // 보기 버튼들
    modal.querySelectorAll('[data-reservation-id]').forEach(btn => {
        btn.addEventListener('click', () => {
            const reservationId = btn.getAttribute('data-reservation-id');
            const reservation = reservations.find(r => r.id === reservationId);
            if (reservation) {
                // 해당 특별실 선택
                if (reservation.roomId !== AppState.currentRoomId) {
                    selectRoom(reservation.roomId);
                }
                // 해당 주로 이동
                const resDate = parseDateISO(reservation.date);
                AppState.currentWeek = resDate;
                updateWeekSelector();
                renderSchedule();
                // 예약 모달 표시
                setTimeout(() => {
                    showReservationModal(reservation);
                }, 100);
                document.body.removeChild(modal);
            }
        });
    });
    
    // 모달 외부 클릭 시 닫기
    modal.addEventListener('click', (e) => {
        if (e.target === modal) {
            document.body.removeChild(modal);
        }
    });
}

/**
 * HTML 이스케이프 유틸리티
 */
function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

// 애플리케이션 시작
document.addEventListener('DOMContentLoaded', init);

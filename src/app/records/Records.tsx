"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";

type RecordRow = {
  id: string;
  user_id: string;
  date: string; // YYYY-MM-DD
  category: string;
  odometer: number | null;
  cost: number;
  vendor: string | null;
  notes: string | null;
  receipt_urls: string[] | null;
  trip_name?: string | null;
  created_at: string;
};

function todayYMD() {
  const d = new Date();
  return d.toISOString().slice(0, 10);
}

function thisMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

// ✅ 확정 8개 카테고리
const CATEGORIES = [
  { key: "fuel_oil_tire", label: "차량정비" },
  { key: "grocery", label: "식료품" },
  { key: "medical", label: "의료비" },
  { key: "utility", label: "개스/전기" },
  { key: "dining", label: "외식" },
  { key: "tax", label: "세금" },
  { key: "exercise", label: "운동" },
  { key: "other", label: "기타" },
] as const;

const CATEGORY_LABEL: Record<string, string> = Object.fromEntries(
  CATEGORIES.map((c) => [c.key, c.label])
);

// 과거 데이터 호환(원치 않으면 삭제 가능)
CATEGORY_LABEL["etc"] = "기타";
CATEGORY_LABEL["sports"] = "운동";

const BUCKET = "receipts"; // ✅ 반드시 소문자 receipts
const LAST_TRIP_KEY = "car_notebook_selected_trip_name";

function parseCost(value: string): number {
  const cleaned = value.trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) return NaN;
  return Number(cleaned);
}

function toggleCostSign(value: string): string {
  const cleaned = value.trim();
  return cleaned.startsWith("-") ? cleaned.slice(1) : "-" + cleaned.replace(/^\+/, "");
}

function formatMoney(value: number): string {
  return (Math.abs(value) < 0.005 ? 0 : value).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

// Keep decimal keyboards on phones, including those without a minus key.
function CostInput({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <div>
      <div className="flex items-center gap-2">
        <input
          type="text"
          inputMode="decimal"
          aria-label="금액($)"
          placeholder="금액($) *필수"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="flex-1 border p-2 rounded"
        />
        <button
          type="button"
          aria-label="금액 부호 전환"
          onClick={() => onChange(toggleCostSign(value))}
        >
          +/−
        </button>
      </div>
      <div className="text-sm text-gray-600">돌려받은 금액은 -60.00처럼 입력하거나 +/− 버튼을 누르세요.</div>
    </div>
  );
}

// A full-width, vertical Trip list works better on phones than a native datalist.
function TripPicker({
  id,
  value,
  onChange,
  names,
  placeholder,
}: {
  id: string;
  value: string;
  onChange: (name: string) => void;
  names: string[];
  placeholder: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const pickerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function closeOutside(event: PointerEvent) {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [open]);

  const matches = names.filter((name) =>
    name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
  );

  function choose(name: string) {
    onChange(name);
    setOpen(false);
    setSearch("");
  }

  return (
    <div className="trip-picker" ref={pickerRef}>
      <div className="trip-picker-entry">
        <input
          id={id}
          type="text"
          autoComplete="off"
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          className="trip-picker-toggle"
          aria-expanded={open}
          aria-controls={id + "-options"}
          onClick={() => {
            setSearch("");
            setOpen((current) => !current);
          }}
        >
          {open ? "닫기 ▲" : "Trip 목록 ▼"}
        </button>
      </div>
      {open && (
        <div className="trip-picker-panel" id={id + "-options"}>
          <input
            type="search"
            aria-label="Trip 목록에서 검색"
            placeholder="Trip 검색"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="trip-picker-list">
            {!search.trim() && (
              <button type="button" onClick={() => choose("")}>
                Trip 미지정 (여행 지정 해제)
              </button>
            )}
            {matches.map((name) => (
              <button
                type="button"
                key={name}
                className={value.trim() === name ? "trip-picker-selected" : ""}
                onClick={() => choose(name)}
              >
                {name}
              </button>
            ))}
            {matches.length === 0 && (
              <p>일치하는 Trip이 없습니다. 위 칸에 새 이름을 직접 입력할 수 있습니다.</p>
            )}
          </div>
          <p className="trip-picker-hint">목록은 세로로 표시됩니다. 새 여행은 위 이름 칸에 직접 입력하세요.</p>
        </div>
      )}
    </div>
  );
}

export default function Records({ userId }: { userId: string }) {
  const [records, setRecords] = useState<RecordRow[]>([]);
  const [selectedMonth, setSelectedMonth] = useState(thisMonth());
  const [selectedYear, setSelectedYear] = useState(String(new Date().getFullYear()));
  const [expandedCategory, setExpandedCategory] = useState<string | null>(null);
  const [newTripName, setNewTripName] = useState("");
  const [expandedTrip, setExpandedTrip] = useState<string | null>(null);
  const [managingTrips, setManagingTrips] = useState(false);
  const [renamingTrip, setRenamingTrip] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [tripBusy, setTripBusy] = useState(false);
  const [tripNotice, setTripNotice] = useState("");

  // 새 기록
  const [date, setDate] = useState(todayYMD());
  const [category, setCategory] = useState<string>("grocery");
  const [odometer, setOdometer] = useState("");
  const [cost, setCost] = useState("");
  const [vendor, setVendor] = useState("");
  const [notes, setNotes] = useState("");
  const [newFiles, setNewFiles] = useState<FileList | null>(null);

  // 수정 모드
  const [editingId, setEditingId] = useState<string | null>(null);
  const [eDate, setEDate] = useState(todayYMD());
  const [eCategory, setECategory] = useState<string>("grocery");
  const [eOdometer, setEOdometer] = useState("");
  const [eCost, setECost] = useState("");
  const [eVendor, setEVendor] = useState("");
  const [eNotes, setENotes] = useState("");
  const [eTripName, setETripName] = useState("");
  const [eFiles, setEFiles] = useState<FileList | null>(null);
  const [eReceiptUrls, setEReceiptUrls] = useState<string[]>([]);
  const [eReceiptUrlsOriginal, setEReceiptUrlsOriginal] = useState<string[]>([]);

  const [error, setError] = useState<string>("");

  // ✅ 숨김 카메라 input ref (새 기록 / 수정)
  const newCamRef = useRef<HTMLInputElement | null>(null);
  const editCamRef = useRef<HTMLInputElement | null>(null);

  async function loadRecords() {
    setError("");
    // Fetch every page: Supabase installations commonly cap a result at 1,000 rows.
    const pageSize = 500;
    const allRecords: RecordRow[] = [];
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await supabase
        .from("records")
        .select("*")
        .eq("user_id", userId)
        .order("date", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + pageSize - 1);

      if (error) {
        setError(error.message);
        return;
      }
      const page = (data as RecordRow[]) ?? [];
      allRecords.push(...page);
      if (page.length < pageSize) break;
    }
    setRecords(allRecords);
  }

  useEffect(() => {
    if (userId) loadRecords();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  // Restore the last selected trip for new expenses (same key used previously).
  useEffect(() => {
    try {
      setNewTripName(window.localStorage.getItem(LAST_TRIP_KEY) || "");
    } catch {
      // Private browsing / disabled storage: use an empty trip name.
    }
  }, []);

  // ---------------- Storage helpers ----------------

  async function compressReceipt(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.type === "image/svg+xml") return file;

  const bitmap = await createImageBitmap(file);
  try {
    const maxSize = 1600;
    const scale = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);

    const ctx = canvas.getContext("2d");
    if (!ctx) return file;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.75)
    );
    if (!blob || blob.size >= file.size) return file;

    return new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", {
      type: "image/jpeg",
    });
  } finally {
    bitmap.close();
  }
}
  async function uploadReceipts(recordId: string, files: FileList) {
    const uploadedUrls: string[] = [];

    for (let i = 0; i < files.length; i++) {
const f = await compressReceipt(files[i]);
      const ext = f.name.split(".").pop() || "jpg";
      const safeExt = ext.toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
      const filename = `${crypto.randomUUID()}.${safeExt}`;

      // userId/recordId/filename 형태
      const path = `${userId}/${recordId}/${filename}`;

      const { error: upErr } = await supabase.storage
        .from(BUCKET)
        .upload(path, f, { upsert: false, contentType: f.type });

      if (upErr) throw new Error(upErr.message);

      // bucket이 Public일 때 (현재 방식)
      const publicUrl = `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${path}`;
      uploadedUrls.push(publicUrl);
    }

    return uploadedUrls;
  }

  function extractStoragePathFromPublicUrl(url: string) {
    try {
      const u = new URL(url);
      const p = u.pathname;

      const marker1 = "/storage/v1/object/public/";
      const marker2 = "/storage/v1/object/sign/";
      let idx = p.indexOf(marker1);
      let marker = marker1;
      if (idx === -1) {
        idx = p.indexOf(marker2);
        marker = marker2;
      }
      if (idx === -1) return null;

      const after = p.slice(idx + marker.length); // receipts/userId/recordId/file.jpg
      const prefix = `${BUCKET}/`;
      if (!after.startsWith(prefix)) return null;

      return after.slice(prefix.length); // userId/recordId/file.jpg
    } catch {
      return null;
    }
  }

  async function removeReceiptFilesByUrls(urls: string[]) {
    const paths = urls
      .map(extractStoragePathFromPublicUrl)
      .filter((x): x is string => !!x);

    if (paths.length === 0) return;

    const { error } = await supabase.storage.from(BUCKET).remove(paths);
    if (error) throw new Error(error.message);
  }

  // ---------------- UI helpers ----------------

  function resetNewForm() {
    setCost("");
    setVendor("");
    setNotes("");
    setOdometer("");
    setNewFiles(null);
    // ✅ 같은 파일 다시 찍어도 onChange가 뜨도록 value 비우기
    if (newCamRef.current) newCamRef.current.value = "";
  }

  function openNewCamera() {
    if (!newCamRef.current) return;
    newCamRef.current.value = ""; // 같은 파일/사진도 다시 선택되게
    newCamRef.current.click();
  }

  function openEditCamera() {
    if (!editCamRef.current) return;
    editCamRef.current.value = "";
    editCamRef.current.click();
  }

  // ---------------- Create ----------------

  async function handleSave() {
    setError("");

    if (!cost.trim()) {
      setError("금액을 입력하세요.");
      return;
    }
    if (category === "fuel_oil_tire" && !odometer) {
      setError("차량정비는 주행거리를 입력해야 합니다.");
      return;
    }

    const costNum = parseCost(cost);
    if (!Number.isFinite(costNum)) {
      setError("금액을 올바른 숫자로 입력하세요.");
      return;
    }

    let odoNum: number | null = null;
    if (category === "fuel_oil_tire") {
      const n = Number(odometer);
      if (!Number.isFinite(n) || n <= 0) {
        setError("주행거리를 올바른 숫자로 입력하세요.");
        return;
      }
      odoNum = n;
    }

    // 1) 레코드 생성
    const { data: inserted, error: insErr } = await supabase
      .from("records")
      .insert({
        user_id: userId,
        date,
        category,
        odometer: odoNum,
        cost: costNum,
        vendor: vendor.trim() ? vendor.trim() : null,
        notes: notes.trim() ? notes.trim() : null,
        receipt_urls: [],
        trip_name: newTripName.trim() || null,
      })
      .select("*")
      .single();

    if (insErr || !inserted) {
      setError(insErr?.message ?? "저장 실패");
      return;
    }

    // 2) 파일 업로드 후 receipt_urls 업데이트
    try {
      if (newFiles && newFiles.length > 0) {
        const urls = await uploadReceipts(inserted.id, newFiles);
        if (urls.length > 0) {
          const { error: upErr } = await supabase
            .from("records")
            .update({ receipt_urls: urls })
            .eq("id", inserted.id)
            .eq("user_id", userId);

          if (upErr) throw new Error(upErr.message);
        }
      }
    } catch (e: any) {
      setError(`사진 업로드 오류: ${e?.message ?? e}`);
    }

    try {
      window.localStorage.setItem(LAST_TRIP_KEY, newTripName.trim());
    } catch {
      // Storage is optional.
    }
    resetNewForm();
    loadRecords();
  }

  // ---------------- Edit ----------------

  function startEdit(r: RecordRow) {
    setError("");
    setEditingId(r.id);
    setEDate(r.date);
    setECategory(r.category);
    setEOdometer(r.odometer != null ? String(r.odometer) : "");
    setECost(String(r.cost ?? ""));
    setEVendor(r.vendor ?? "");
    setENotes(r.notes ?? "");
    setETripName(r.trip_name ?? "");
    setEReceiptUrls(r.receipt_urls ?? []);
    setEReceiptUrlsOriginal(r.receipt_urls ?? []);
    setEFiles(null);
    if (editCamRef.current) editCamRef.current.value = "";
  }

  function cancelEdit() {
    setEditingId(null);
    setEFiles(null);
    setEReceiptUrls([]);
    setEReceiptUrlsOriginal([]);
    if (editCamRef.current) editCamRef.current.value = "";
  }

  function removeReceiptAt(idx: number) {
    setEReceiptUrls((prev) => prev.filter((_, i) => i !== idx));
  }

  async function saveEdit() {
    if (!editingId) return;
    setError("");

    if (!eCost.trim()) {
      setError("금액을 입력하세요.");
      return;
    }
    if (eCategory === "fuel_oil_tire" && !eOdometer) {
      setError("차량정비는 주행거리를 입력해야 합니다.");
      return;
    }

    const costNum = parseCost(eCost);
    if (!Number.isFinite(costNum)) {
      setError("금액을 올바른 숫자로 입력하세요.");
      return;
    }

    let odoNum: number | null = null;
    if (eCategory === "fuel_oil_tire") {
      const n = Number(eOdometer);
      if (!Number.isFinite(n) || n <= 0) {
        setError("주행거리를 올바른 숫자로 입력하세요.");
        return;
      }
      odoNum = n;
    }

    // 1) 기본 필드 업데이트
    const { error: upErr1 } = await supabase
      .from("records")
      .update({
        date: eDate,
        category: eCategory,
        odometer: odoNum,
        cost: costNum,
        vendor: eVendor.trim() ? eVendor.trim() : null,
        notes: eNotes.trim() ? eNotes.trim() : null,
        trip_name: eTripName.trim() || null,
        receipt_urls: eReceiptUrls,
      })
      .eq("id", editingId)
      .eq("user_id", userId);

    if (upErr1) {
      setError(upErr1.message);
      return;
    }

    // 2) 새 파일 업로드 → receipt_urls에 추가
    let finalUrls = [...eReceiptUrls];

    try {
      if (eFiles && eFiles.length > 0) {
        const newUrls = await uploadReceipts(editingId, eFiles);
        if (newUrls.length > 0) {
          finalUrls = [...finalUrls, ...newUrls];
          const { error: upErr2 } = await supabase
            .from("records")
            .update({ receipt_urls: finalUrls })
            .eq("id", editingId)
            .eq("user_id", userId);

          if (upErr2) throw new Error(upErr2.message);

          setEReceiptUrls(finalUrls);
        }
      }
    } catch (e: any) {
      setError(`사진 업로드 오류: ${e?.message ?? e}`);
    }

    // 3) 제거된 파일 Storage에서도 삭제
    try {
      const removed = eReceiptUrlsOriginal.filter((u) => !finalUrls.includes(u));
      if (removed.length > 0) {
        await removeReceiptFilesByUrls(removed);
      }
    } catch (e: any) {
      setError(`영수증 파일 삭제 오류: ${e?.message ?? e}`);
    }

    setEditingId(null);
    setEFiles(null);
    setEReceiptUrlsOriginal([]);
    if (editCamRef.current) editCamRef.current.value = "";
    loadRecords();
  }

  // ---------------- Delete ----------------

  async function deleteRecord(r: RecordRow) {
    const ok = confirm(
      `${r.date} · ${CATEGORY_LABEL[r.category] ?? r.category} 기록을 삭제할까요?`
    );
    if (!ok) return;

    setError("");

    try {
      if (r.receipt_urls && r.receipt_urls.length > 0) {
        await removeReceiptFilesByUrls(r.receipt_urls);
      }
    } catch (e: any) {
      setError(`영수증 파일 삭제 오류: ${e?.message ?? e}`);
      return;
    }

    const { error: delErr } = await supabase
      .from("records")
      .delete()
      .eq("id", r.id)
      .eq("user_id", userId);

    if (delErr) {
      setError(delErr.message);
      return;
    }

    if (editingId === r.id) cancelEdit();
    loadRecords();
  }

  // Trip names live in records.trip_name, not in a separate trips table.
  // Renaming/unassigning a Trip must preserve the expense rows and receipt files.
  async function changeTripName(oldName: string, nextName: string | null) {
    if (tripBusy || !oldName) return;

    const matched = records.filter((r) => (r.trip_name ?? "").trim() === oldName);
    if (matched.length === 0) {
      setError("해당 Trip의 경비 기록을 찾지 못했습니다.");
      return;
    }

    if (nextName !== null && !nextName.trim()) {
      setError("새 Trip 이름을 입력하세요. Trip을 없애려면 삭제 버튼을 사용하세요.");
      return;
    }
    const target = nextName === null ? null : nextName.trim();
    if (target === oldName) {
      setRenamingTrip(null);
      return;
    }

    const merging = target !== null && records.some((r) => (r.trip_name ?? "").trim() === target);
    const message = target === null
      ? "Trip ‘" + oldName + "’ 지정만 삭제할까요? " + matched.length + "건의 경비 및 영수증은 그대로 남고 ‘Trip 미지정’으로 옮겨집니다."
      : "Trip ‘" + oldName + "’의 " + matched.length + "건 이름을 ‘" + target + "’(으)로 변경할까요?" +
        (merging ? " 기존 ‘" + target + "’ Trip과 합쳐집니다." : "");
    if (!window.confirm(message)) return;

    // Exact stored spellings may differ by surrounding whitespace.
    const storedNames = [...new Set(matched.map((r) => r.trip_name).filter((s): s is string => !!s))];
    setTripBusy(true);
    setError("");
    setTripNotice("");
    try {
      const { data, error: updateError } = await supabase
        .from("records")
        .update({ trip_name: target })
        .eq("user_id", userId)
        .in("trip_name", storedNames)
        .select("id");

      if (updateError) throw new Error(updateError.message);
      if ((data?.length ?? 0) < matched.length) {
        throw new Error("일부 기록이 변경되지 않았습니다. 목록을 다시 확인해 주세요.");
      }

      const replacement = target ?? "";
      setNewTripName((current) => current.trim() === oldName ? replacement : current);
      setETripName((current) => current.trim() === oldName ? replacement : current);
      setExpandedTrip((current) => current === oldName ? replacement : current);
      try {
        if ((window.localStorage.getItem(LAST_TRIP_KEY) ?? "").trim() === oldName) {
          window.localStorage.setItem(LAST_TRIP_KEY, replacement);
        }
      } catch {
        // Local storage is optional.
      }

      setRenamingTrip(null);
      await loadRecords();
      setTripNotice(target === null
        ? "Trip 지정이 해제되었습니다. 경비 " + matched.length + "건과 영수증은 유지됩니다."
        : "Trip 이름을 변경했습니다. 경비 " + matched.length + "건에도 반영되었습니다.");
    } catch (e: unknown) {
      await loadRecords();
      setError("Trip 수정 실패: " + (e instanceof Error ? e.message : String(e)));
    } finally {
      setTripBusy(false);
    }
  }

  // ---------------- Derived ----------------

  const filtered = useMemo(() => {
    return records.filter((r) => r.date.startsWith(selectedMonth));
  }, [records, selectedMonth]);

  const monthTotal = useMemo(() => {
    return filtered.reduce((sum, r) => sum + (Number(r.cost) || 0), 0);
  }, [filtered]);

  // Annual category totals include every expense, regardless of Trip or selected month.
  // Keep historic category keys grouped with their current names.
  const availableYears = useMemo(() => {
    const years = new Set<string>([String(new Date().getFullYear())]);
    for (const row of records) {
      const year = row.date.slice(0, 4);
      if (/^\d{4}$/.test(year)) years.add(year);
    }
    return [...years].sort((a, b) => b.localeCompare(a));
  }, [records]);

  const annualCategories = useMemo(() => {
    const groups = new Map<string, { key: string; label: string; total: number; items: RecordRow[] }>();
    for (const category of CATEGORIES) {
      groups.set(category.key, { key: category.key, label: category.label, total: 0, items: [] });
    }
    for (const row of records) {
      if (!row.date.startsWith(selectedYear + "-")) continue;
      const key = row.category === "sports" ? "exercise"
        : row.category === "etc" ? "other" : row.category;
      const group = groups.get(key) ?? {
        key, label: CATEGORY_LABEL[key] ?? key, total: 0, items: [],
      };
      group.total += Number(row.cost) || 0;
      group.items.push(row);
      groups.set(key, group);
    }
    return [...groups.values()];
  }, [records, selectedYear]);

  const annualTotal = annualCategories.reduce((sum, group) => sum + group.total, 0);
  const annualCount = annualCategories.reduce((sum, group) => sum + group.items.length, 0);

  // All-time trip totals, independent of the selected month.
  // Empty trip name is a separate "unassigned" group so old records remain visible.
  const tripSummaries = useMemo(() => {
    const byTrip = new Map<string, { name: string; total: number; items: RecordRow[] }>();
    for (const row of records) {
      const name = (row.trip_name ?? "").trim();
      const group = byTrip.get(name) ?? { name, total: 0, items: [] };
      group.total += Number(row.cost) || 0;
      group.items.push(row);
      byTrip.set(name, group);
    }
    return [...byTrip.values()].sort((a, b) => {
      if (!a.name) return 1;
      if (!b.name) return -1;
      return a.name.localeCompare(b.name, "ko");
    });
  }, [records]);

  const tripNames = useMemo(() => {
    const names = new Set(records.map((r) => (r.trip_name ?? "").trim()).filter(Boolean));
    return [...names].sort((a, b) => a.localeCompare(b, "ko"));
  }, [records]);

  // ---------------- Render ----------------

  return (
    <div className="car-records p-4 max-w-xl mx-auto space-y-4">
      <div className="flex items-end justify-between">
        <h1 className="text-2xl font-extrabold">가계부</h1>
        <div className="text-sm text-gray-600">월별 지출 기록</div>
      </div>

      <h2 className="text-xl font-bold">이번달 합계: {formatMoney(monthTotal)}</h2>

      <div>
        <label className="block text-sm mb-1">월 선택</label>
        <input
          type="month"
          value={selectedMonth}
          onChange={(e) => setSelectedMonth(e.target.value)}
          className="border p-2 rounded w-full"
        />
      </div>

      <section className="category-section" aria-label="연도별 카테고리 지출 합계">
        <div className="category-heading">
          <h3>연도별 카테고리 합계</h3>
          <div className="category-year-picker">
            <label htmlFor="category-year">조회 연도</label>
            <select
              id="category-year"
              value={selectedYear}
              onChange={(e) => {
                setSelectedYear(e.target.value);
                setExpandedCategory(null);
              }}
            >
              {availableYears.map((year) => (
                <option key={year} value={year}>{year}년</option>
              ))}
            </select>
          </div>
        </div>
        <p className="category-annual-total">
          {selectedYear}년 전체 합계: <strong>{formatMoney(annualTotal)}</strong>
          <span> ({annualCount}건)</span>
        </p>
        {annualCount === 0 && (
          <p className="text-sm text-gray-600">선택한 연도에 지출 기록이 없습니다.</p>
        )}
        {annualCategories.map((group) => (
          <div className="category-group" key={group.key}>
            <button
              type="button"
              className="category-toggle"
              aria-expanded={expandedCategory === group.key}
              onClick={() => setExpandedCategory((current) => current === group.key ? null : group.key)}
            >
              <span className="category-name">
                {group.label} <small>({group.items.length}건)</small>
              </span>
              <strong>{formatMoney(group.total)} <span aria-hidden="true">{expandedCategory === group.key ? "▲" : "▼"}</span></strong>
            </button>
            {expandedCategory === group.key && (
              <div className="category-details">
                {group.items.length === 0 ? (
                  <p className="text-sm text-gray-600">이 카테고리에 해당하는 기록이 없습니다.</p>
                ) : group.items.map((item) => (
                  <div className="category-detail-row" key={item.id}>
                    <div className="category-detail-description">
                      <strong>{item.date}</strong>
                      {item.vendor ? " · " + item.vendor : ""}
                      {item.trip_name ? <div className="text-sm text-gray-600">Trip: {item.trip_name}</div> : null}
                      {item.odometer != null ? <div className="text-sm text-gray-600">주행거리: {item.odometer.toLocaleString()} mi</div> : null}
                      {item.notes ? <div className="text-sm text-gray-600 whitespace-pre-wrap">{item.notes}</div> : null}
                      {!!item.receipt_urls?.length && (
                        <div className="category-receipts">
                          {item.receipt_urls.map((url, index) => (
                            <a key={index} href={url} target="_blank" rel="noreferrer">
                              영수증 {index + 1}
                            </a>
                          ))}
                        </div>
                      )}
                    </div>
                    <strong>{formatMoney(Number(item.cost) || 0)}</strong>
                  </div>
                ))}
              </div>
            )}
          </div>
        ))}
      </section>

      <section className="trip-section" aria-label="Trip별 경비 합계">
        <div className="trip-section-heading">
          <h3 className="font-semibold">Trip별 경비 합계 (전체 기간)</h3>
          <button
            type="button"
            aria-expanded={managingTrips}
            onClick={() => {
              setManagingTrips((current) => !current);
              setRenamingTrip(null);
              setTripNotice("");
            }}
          >
            {managingTrips ? "Trip 관리 닫기" : "Trip 관리 / 이름 수정·삭제"}
          </button>
        </div>
        {managingTrips && (
          <div className="trip-manage">
            <p>Trip 이름을 수정하면 그 여행의 모든 경비에 반영됩니다. 삭제해도 경비와 영수증은 삭제되지 않습니다.</p>
            {tripSummaries.filter((trip) => !!trip.name).length === 0 && (
              <p>관리할 Trip이 없습니다.</p>
            )}
            {tripSummaries.filter((trip) => !!trip.name).map((trip) => (
              <div className="trip-manage-row" key={trip.name}>
                {renamingTrip === trip.name ? (
                  <>
                    <label htmlFor="trip-rename-input">Trip 이름 수정 ({trip.items.length}건)</label>
                    <input
                      id="trip-rename-input"
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      disabled={tripBusy}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void changeTripName(trip.name, renameDraft);
                        if (e.key === "Escape") setRenamingTrip(null);
                      }}
                    />
                    <div className="trip-manage-actions">
                      <button type="button" disabled={tripBusy} onClick={() => changeTripName(trip.name, renameDraft)}>저장</button>
                      <button type="button" disabled={tripBusy} onClick={() => setRenamingTrip(null)}>취소</button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="trip-manage-name">{trip.name} <small>({trip.items.length}건)</small></div>
                    <div className="trip-manage-actions">
                      <button
                        type="button"
                        disabled={tripBusy}
                        onClick={() => {
                          setRenamingTrip(trip.name);
                          setRenameDraft(trip.name);
                          setTripNotice("");
                        }}
                      >
                        이름 수정
                      </button>
                      <button
                        type="button"
                        disabled={tripBusy}
                        onClick={() => changeTripName(trip.name, null)}
                      >
                        Trip 삭제
                      </button>
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        )}
        {tripNotice && <p className="trip-notice" role="status">{tripNotice}</p>}
        {tripSummaries.length === 0 ? (
          <p className="text-sm text-gray-600">아직 기록이 없습니다.</p>
        ) : (
          tripSummaries.map((trip) => (
            <div className="trip-group" key={trip.name || "__unassigned"}>
              <button
                type="button"
                className="trip-toggle"
                aria-expanded={expandedTrip === trip.name}
                onClick={() => setExpandedTrip(expandedTrip === trip.name ? null : trip.name)}
              >
                <span>{trip.name || "Trip 미지정"} <small>({trip.items.length}건)</small></span>
                <strong>{formatMoney(trip.total)} {expandedTrip === trip.name ? "▲" : "▼"}</strong>
              </button>
              {expandedTrip === trip.name && (
                <div className="trip-details">
                  {trip.items.map((item) => (
                    <div className="trip-detail-row" key={item.id}>
                      <div>
                        <strong>{item.date}</strong> · {CATEGORY_LABEL[item.category] ?? item.category}
                        {item.vendor ? ` · ${item.vendor}` : ""}
                        {item.notes ? <div className="text-sm text-gray-600">{item.notes}</div> : null}
                        {item.receipt_urls?.length ? (
                          <a href={item.receipt_urls[0]} target="_blank" rel="noreferrer">영수증 보기</a>
                        ) : null}
                      </div>
                      <strong>{formatMoney(Number(item.cost) || 0)}</strong>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))
        )}
      </section>

      {error && <div className="text-red-600 whitespace-pre-wrap">{error}</div>}

      {/* 새 기록 */}
      <div className="space-y-2 border p-3 rounded">
        <h3 className="font-semibold">새 기록</h3>

        <input
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
          className="w-full border p-2 rounded"
        />

        <select
          value={category}
          onChange={(e) => {
            const v = e.target.value;
            setCategory(v);
            if (v !== "fuel_oil_tire") setOdometer("");
          }}
          className="w-full border p-2 rounded"
        >
          {CATEGORIES.map((c) => (
            <option key={c.key} value={c.key}>
              {c.label}
            </option>
          ))}
        </select>

        <div className="trip-field">
          <label htmlFor="new-trip-name">Trip (여행 이름, 선택사항)</label>
          <TripPicker
            id="new-trip-name"
            names={tripNames}
            value={newTripName}
            onChange={setNewTripName}
            placeholder="예: 2026 Spring West Road Trip"
          />
          <p className="text-sm text-gray-600">기존 여행을 선택하거나 새 이름을 입력하세요. 선택한 Trip은 다음 기록에도 유지됩니다.</p>
        </div>

        {category === "fuel_oil_tire" && (
          <input
            type="number"
            inputMode="numeric"
            placeholder="주행거리(마일) *필수"
            value={odometer}
            onChange={(e) => setOdometer(e.target.value)}
            className="w-full border p-2 rounded"
          />
        )}

        <CostInput value={cost} onChange={setCost} />

        <input
          placeholder="장소"
          value={vendor}
          onChange={(e) => setVendor(e.target.value)}
          className="w-full border p-2 rounded"
        />

        <textarea
          placeholder="메모"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className="w-full border p-2 rounded"
        />

        {/* ✅ 방법1: 숨겨진 input + 버튼 */}
        <div className="space-y-2">
          <div className="text-sm font-medium">영수증 사진</div>

          <input
            ref={newCamRef}
            type="file"
            accept="image/*"
            capture="environment"
            multiple
            style={{ display: "none" }}
            onChange={(e) => setNewFiles(e.target.files)}
          />

          <div className="flex gap-2">
            <button
              type="button"
              onClick={openNewCamera}
              className="flex-1 bg-blue-600 text-white p-2 rounded"
            >
              📸 사진 찍기
            </button>

            <button
              type="button"
              onClick={() => {
                setNewFiles(null);
                if (newCamRef.current) newCamRef.current.value = "";
              }}
              className="border p-2 rounded"
            >
              선택 취소
            </button>
          </div>

          <div className="text-sm text-gray-600">
            {newFiles?.length ? `선택됨: ${newFiles.length}장` : "선택된 사진 없음"}
          </div>
        </div>

        <button onClick={handleSave} className="w-full bg-black text-white p-2 rounded">
          저장
        </button>
      </div>

      {/* 최근 기록 */}
      <div className="space-y-2">
        <h3 className="font-semibold">최근 기록</h3>

        {filtered.map((r) => {
          const isEditing = editingId === r.id;

          return (
            <div key={r.id} className="border p-2 rounded space-y-2">
              {!isEditing ? (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      {r.date} · {CATEGORY_LABEL[r.category] ?? r.category} · {formatMoney(Number(r.cost) || 0)}
                      {r.category === "fuel_oil_tire" && r.odometer != null ? ` · ${r.odometer} mi` : ""}
                    </div>
                    <div className="flex gap-2">
                      <button className="border px-2 py-1 rounded" onClick={() => startEdit(r)}>
                        수정
                      </button>
                      <button className="border px-2 py-1 rounded" onClick={() => deleteRecord(r)}>
                        삭제
                      </button>
                    </div>
                  </div>

                  {r.vendor && <div className="text-sm">{r.vendor}</div>}
                  {r.trip_name && <div className="text-sm">Trip: {r.trip_name}</div>}
                  {r.notes && <div className="text-sm whitespace-pre-wrap">{r.notes}</div>}

                  {!!(r.receipt_urls?.length) && (
                    <div className="text-sm">
                      영수증: {r.receipt_urls.length}장{" "}
                      {r.receipt_urls.slice(0, 3).map((u, idx) => (
                        <a key={idx} href={u} target="_blank" rel="noreferrer" className="underline ml-2">
                          보기{idx + 1}
                        </a>
                      ))}
                      {r.receipt_urls.length > 3 ? <span className="ml-2">...</span> : null}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="font-semibold">수정</div>

                  <input
                    type="date"
                    value={eDate}
                    onChange={(e) => setEDate(e.target.value)}
                    className="w-full border p-2 rounded"
                  />

                  <select
                    value={eCategory}
                    onChange={(e) => {
                      const v = e.target.value;
                      setECategory(v);
                      if (v !== "fuel_oil_tire") setEOdometer("");
                    }}
                    className="w-full border p-2 rounded"
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </select>

                  <div className="trip-field">
                    <label htmlFor="edit-trip-name">Trip (여행 이름, 선택사항)</label>
                    <TripPicker
                      id="edit-trip-name"
                      names={tripNames}
                      value={eTripName}
                      onChange={setETripName}
                      placeholder="Trip 미지정"
                    />
                  </div>

                  {eCategory === "fuel_oil_tire" && (
                    <input
                      type="number"
                      inputMode="numeric"
                      placeholder="주행거리(마일) *필수"
                      value={eOdometer}
                      onChange={(e) => setEOdometer(e.target.value)}
                      className="w-full border p-2 rounded"
                    />
                  )}

                  <CostInput value={eCost} onChange={setECost} />

                  <input
                    placeholder="장소"
                    value={eVendor}
                    onChange={(e) => setEVendor(e.target.value)}
                    className="w-full border p-2 rounded"
                  />

                  <textarea
                    placeholder="메모"
                    value={eNotes}
                    onChange={(e) => setENotes(e.target.value)}
                    className="w-full border p-2 rounded"
                  />

                  {/* 기존 영수증 목록 + 제거 */}
                  <div className="space-y-1">
                    <div className="text-sm">기존 영수증</div>
                    {eReceiptUrls.length === 0 ? (
                      <div className="text-sm text-gray-600">없음</div>
                    ) : (
                      eReceiptUrls.map((u, idx) => (
                        <div key={idx} className="flex items-center justify-between">
                          <a href={u} target="_blank" rel="noreferrer" className="underline text-sm">
                            보기 {idx + 1}
                          </a>
                          <button className="border px-2 py-1 rounded text-sm" onClick={() => removeReceiptAt(idx)}>
                            제거
                          </button>
                        </div>
                      ))
                    )}
                  </div>

                  {/* ✅ 방법1: 숨겨진 input + 버튼 (수정에서 영수증 추가) */}
                  <div className="space-y-2">
                    <div className="text-sm font-medium">영수증 추가</div>

                    <input
                      ref={editCamRef}
                      type="file"
                      accept="image/*"
                      capture="environment"
                      multiple
                      style={{ display: "none" }}
                      onChange={(e) => setEFiles(e.target.files)}
                    />

                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={openEditCamera}
                        className="flex-1 bg-blue-600 text-white p-2 rounded"
                      >
                        📸 사진 찍기
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setEFiles(null);
                          if (editCamRef.current) editCamRef.current.value = "";
                        }}
                        className="border p-2 rounded"
                      >
                        선택 취소
                      </button>
                    </div>

                    <div className="text-sm text-gray-600">
                      {eFiles?.length ? `선택됨: ${eFiles.length}장` : "선택된 사진 없음"}
                    </div>
                  </div>

                  <div className="flex gap-2">
                    <button className="flex-1 bg-black text-white p-2 rounded" onClick={saveEdit}>
                      저장
                    </button>
                    <button className="flex-1 border p-2 rounded" onClick={cancelEdit}>
                      취소
                    </button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

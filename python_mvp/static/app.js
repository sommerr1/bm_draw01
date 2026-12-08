const PX_PER_MM = 2.5;
const FORMATS = {
  A4: { w: 210, h: 297 },
  A3: { w: 297, h: 420 },
};

let parsedBlocks = [];
let sheets = [];
let activeSheetId = null;
let selectedNode = null;
let clipboardBlockData = null;

const dxfInput = document.getElementById("dxfInput");
const blocksListEl = document.getElementById("blocksList");
const sheetsContainerEl = document.getElementById("sheetsContainer");
const statusBoxEl = document.getElementById("statusBox");

function showError(msg) {
  statusBoxEl.textContent = msg;
  statusBoxEl.classList.remove("hidden");
}

function clearError() {
  statusBoxEl.textContent = "";
  statusBoxEl.classList.add("hidden");
}

function getSheetDimensionsMm(sheet) {
  const base = FORMATS[sheet.format];
  if (sheet.orientation === "landscape") {
    return { w: base.h, h: base.w };
  }
  return { w: base.w, h: base.h };
}

function svgToImage(svgText) {
  return new Promise((resolve, reject) => {
    const blob = new Blob([svgText], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

function addSheet(format = "A4") {
  const id = "sheet_" + Math.random().toString(36).slice(2, 8);
  const sheet = {
    id,
    format,
    orientation: "portrait",
    stage: null,
    layer: null,
    transformer: null,
  };
  sheets.push(sheet);
  activeSheetId = id;
  renderAllSheets();
}

function renderAllSheets() {
  sheetsContainerEl.innerHTML = "";
  selectedNode = null;

  sheets.forEach((sheet, idx) => {
    const dims = getSheetDimensionsMm(sheet);
    const wrapper = document.createElement("div");
    wrapper.className = "sheet-wrapper";

    const toolbar = document.createElement("div");
    toolbar.className = "sheet-toolbar" + (sheet.id === activeSheetId ? " active" : "");

    const title = document.createElement("span");
    title.textContent = `Лист ${idx + 1} · ${sheet.format} (${sheet.orientation === "portrait" ? "Книжная" : "Альбомная"}) · ${dims.w}×${dims.h} мм`;
    toolbar.appendChild(title);

    const btns = document.createElement("div");
    btns.className = "sheet-toolbar-btns";

    const btnRotate = document.createElement("button");
    btnRotate.className = "btn-secondary";
    btnRotate.textContent = "Повернуть лист";
    btnRotate.onclick = () => {
      sheet.orientation = sheet.orientation === "portrait" ? "landscape" : "portrait";
      resizeSheetStage(sheet);
      toolbar.querySelector("span").textContent =
        `Лист ${idx + 1} · ${sheet.format} (${sheet.orientation === "portrait" ? "Книжная" : "Альбомная"}) · ${getSheetDimensionsMm(sheet).w}×${getSheetDimensionsMm(sheet).h} мм`;
    };

    const btnFormat = document.createElement("button");
    btnFormat.className = "btn-secondary";
    btnFormat.textContent = sheet.format === "A4" ? "Сменить на A3" : "Сменить на A4";
    btnFormat.onclick = () => {
      sheet.format = sheet.format === "A4" ? "A3" : "A4";
      btnFormat.textContent = sheet.format === "A4" ? "Сменить на A3" : "Сменить на A4";
      resizeSheetStage(sheet);
      toolbar.querySelector("span").textContent =
        `Лист ${idx + 1} · ${sheet.format} (${sheet.orientation === "portrait" ? "Книжная" : "Альбомная"}) · ${getSheetDimensionsMm(sheet).w}×${getSheetDimensionsMm(sheet).h} мм`;
    };

    const btnDelete = document.createElement("button");
    btnDelete.className = "btn-secondary";
    btnDelete.textContent = "Удалить";
    btnDelete.onclick = () => {
      if (sheets.length <= 1) return;
      sheets = sheets.filter((s) => s.id !== sheet.id);
      if (activeSheetId === sheet.id) activeSheetId = sheets[0].id;
      renderAllSheets();
    };

    btns.append(btnRotate, btnFormat, btnDelete);
    toolbar.appendChild(btns);

    const canvasBox = document.createElement("div");
    canvasBox.className = "sheet-canvas-box";
    const stageWidth = dims.w * PX_PER_MM;
    const stageHeight = dims.h * PX_PER_MM;
    canvasBox.style.width = stageWidth + "px";
    canvasBox.style.height = stageHeight + "px";

    wrapper.append(toolbar, canvasBox);
    sheetsContainerEl.appendChild(wrapper);

    const stage = new Konva.Stage({
      container: canvasBox,
      width: stageWidth,
      height: stageHeight,
    });
    const layer = new Konva.Layer();
    const transformer = new Konva.Transformer({
      keepRatio: true,
      enabledAnchors: ["top-left", "top-right", "bottom-left", "bottom-right"],
      rotateEnabled: true,
    });
    layer.add(transformer);
    stage.add(layer);

    sheet.stage = stage;
    sheet.layer = layer;
    sheet.transformer = transformer;

    stage.on("mousedown touchstart", (e) => {
      activeSheetId = sheet.id;
      document.querySelectorAll(".sheet-toolbar").forEach((el) => el.classList.remove("active"));
      toolbar.classList.add("active");

      if (e.target === stage) {
        sheets.forEach((s) => s.transformer && s.transformer.nodes([]));
        selectedNode = null;
      }
    });

    canvasBox.addEventListener("dragover", (e) => e.preventDefault());
    canvasBox.addEventListener("drop", async (e) => {
      e.preventDefault();
      const blockId = e.dataTransfer.getData("text/plain");
      const block = parsedBlocks.find((b) => b.id === blockId);
      if (!block) return;
      const rect = canvasBox.getBoundingClientRect();
      const xMm = Math.max(0, (e.clientX - rect.left) / PX_PER_MM - block.widthMm / 2);
      const yMm = Math.max(0, (e.clientY - rect.top) / PX_PER_MM - block.heightMm / 2);
      await addBlockToSheet(sheet, block, xMm, yMm);
    });
  });
}

function resizeSheetStage(sheet) {
  const dims = getSheetDimensionsMm(sheet);
  const w = dims.w * PX_PER_MM;
  const h = dims.h * PX_PER_MM;
  sheet.stage.width(w);
  sheet.stage.height(h);
  const container = sheet.stage.container();
  container.style.width = w + "px";
  container.style.height = h + "px";
  sheet.layer.draw();
}

async function addBlockToSheet(sheet, block, xMm = 15, yMm = 15, widthMm = null, heightMm = null, rotationDeg = 0) {
  const img = await svgToImage(block.svg);
  const wMm = widthMm || block.widthMm;
  const hMm = heightMm || block.heightMm;

  const node = new Konva.Image({
    image: img,
    x: xMm * PX_PER_MM,
    y: yMm * PX_PER_MM,
    width: wMm * PX_PER_MM,
    height: hMm * PX_PER_MM,
    rotation: rotationDeg,
    draggable: true,
    name: "drawing-block",
  });
  node.setAttr("blockMeta", {
    svg: block.svg,
    widthMm: wMm,
    heightMm: hMm,
  });

  node.on("mousedown touchstart", (e) => {
    e.cancelBubble = true;
    activeSheetId = sheet.id;
    sheets.forEach((s) => s.transformer && s.transformer.nodes([]));
    sheet.transformer.nodes([node]);
    selectedNode = { sheet, node };
  });

  sheet.layer.add(node);
  sheet.transformer.moveToTop();
  sheet.transformer.nodes([node]);
  selectedNode = { sheet, node };
  sheet.layer.draw();
}

function renderBlocksSidebar() {
  blocksListEl.innerHTML = "";
  if (parsedBlocks.length === 0) {
    blocksListEl.innerHTML = '<p class="empty-hint">Подходящих блоков не найдено.</p>';
    return;
  }

  parsedBlocks.forEach((blk) => {
    const card = document.createElement("div");
    card.className = "block-card";
    card.draggable = true;

    const meta = document.createElement("div");
    meta.className = "block-meta";
    meta.textContent = `${blk.kind} · ${blk.widthMm} × ${blk.heightMm} мм`;

    const preview = document.createElement("div");
    preview.className = "block-preview";
    preview.innerHTML = blk.svg;

    card.append(meta, preview);
    card.ondragstart = (e) => {
      e.dataTransfer.setData("text/plain", blk.id);
    };
    card.onclick = async () => {
      const targetSheet = sheets.find((s) => s.id === activeSheetId) || sheets[0];
      if (targetSheet) {
        await addBlockToSheet(targetSheet, blk, 15, 15);
      }
    };
    blocksListEl.appendChild(card);
  });
}

dxfInput.addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  clearError();

  const form = new FormData();
  form.append("file", file);

  try {
    const res = await fetch("/api/parse-dxf", { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok) {
      showError(`Ошибка (${data.stage || "server"}): ${data.error}\n${data.traceback || ""}`);
      return;
    }
    parsedBlocks = data.blocks || [];
    renderBlocksSidebar();
  } catch (err) {
    showError("Сетевая ошибка при загрузке DXF: " + err.message);
  }
});

document.getElementById("btnAddA4").onclick = () => addSheet("A4");
document.getElementById("btnAddA3").onclick = () => addSheet("A3");

document.getElementById("btnExportPdf").onclick = async () => {
  clearError();
  const pagesPayload = sheets.map((s) => {
    const nodes = s.layer.find(".drawing-block");
    const blocks = nodes.map((node) => {
      const meta = node.getAttr("blockMeta");
      return {
        svg: meta.svg,
        xMm: Number((node.x() / PX_PER_MM).toFixed(2)),
        yMm: Number((node.y() / PX_PER_MM).toFixed(2)),
        widthMm: Number(((node.width() * node.scaleX()) / PX_PER_MM).toFixed(2)),
        heightMm: Number(((node.height() * node.scaleY()) / PX_PER_MM).toFixed(2)),
        rotationDeg: Number(node.rotation().toFixed(2)),
      };
    });
    return {
      id: s.id,
      format: s.format,
      orientation: s.orientation,
      blocks,
    };
  });

  try {
    const res = await fetch("/api/export-pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pages: pagesPayload }),
    });
    if (!res.ok) {
      const errData = await res.json();
      showError("Ошибка экспорта PDF: " + (errData.error || res.statusText));
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "assembly-drawings.pdf";
    a.click();
    URL.revokeObjectURL(url);
  } catch (err) {
    showError("Ошибка сети при экспорте PDF: " + err.message);
  }
};

window.addEventListener("keydown", async (e) => {
  if ((e.key === "Delete" || e.key === "Backspace") && selectedNode) {
    selectedNode.sheet.transformer.nodes([]);
    selectedNode.node.destroy();
    selectedNode.sheet.layer.draw();
    selectedNode = null;
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && selectedNode) {
    const n = selectedNode.node;
    const meta = n.getAttr("blockMeta");
    clipboardBlockData = {
      svg: meta.svg,
      widthMm: (n.width() * n.scaleX()) / PX_PER_MM,
      heightMm: (n.height() * n.scaleY()) / PX_PER_MM,
      rotationDeg: n.rotation(),
    };
  }

  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v" && clipboardBlockData) {
    const targetSheet = sheets.find((s) => s.id === activeSheetId) || sheets[0];
    if (targetSheet) {
      await addBlockToSheet(
        targetSheet,
        { svg: clipboardBlockData.svg, widthMm: clipboardBlockData.widthMm, heightMm: clipboardBlockData.heightMm },
        20,
        20,
        clipboardBlockData.widthMm,
        clipboardBlockData.heightMm,
        clipboardBlockData.rotationDeg,
      );
    }
  }
});

// Инициализируем первый лист A4 при старте
addSheet("A4");

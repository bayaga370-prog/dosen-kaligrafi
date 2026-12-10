/* Qalam Studio — interaksi kecil tanpa dependensi. */
(function () {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* Navigasi seluler */
  const app = $(".app");
  if (app) {
    const toggle = $("[data-toggle-nav]");
    const close = $("[data-close-nav]");
    if (toggle) toggle.addEventListener("click", () => app.classList.toggle("is-nav-open"));
    if (close) close.addEventListener("click", () => app.classList.remove("is-nav-open"));
    $$(".sidebar a").forEach((link) => link.addEventListener("click", () => app.classList.remove("is-nav-open")));
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") app.classList.remove("is-nav-open");
    });
  }

  /* Tampilkan / sembunyikan password */
  $$("[data-toggle-password]").forEach((button) => {
    const field = button.closest(".password-field");
    const input = field ? $("input", field) : null;
    if (!input) return;
    button.addEventListener("click", (event) => {
      event.preventDefault();
      const show = input.type === "password";
      input.type = show ? "text" : "password";
      button.classList.toggle("is-visible", show);
      button.setAttribute("aria-pressed", String(show));
      button.setAttribute("aria-label", show ? "Sembunyikan password" : "Tampilkan password");
      input.focus();
    });
  });

  /* Konfirmasi pengiriman form */
  $$("form[data-confirm]").forEach((form) => {
    form.addEventListener("submit", (event) => {
      if (!window.confirm(form.getAttribute("data-confirm"))) event.preventDefault();
    });
  });

  /* Kecepatan putar video */
  $$("[data-video]").forEach((block) => {
    const video = $("video", block);
    if (!video) return;
    $$("[data-speed]", block).forEach((button) => {
      button.addEventListener("click", () => {
        const speed = Number(button.getAttribute("data-speed"));
        if (!Number.isFinite(speed)) return;
        video.playbackRate = speed;
        video.preservesPitch = true;
        $$("[data-speed]", block).forEach((item) => item.classList.toggle("is-active", item === button));
      });
    });
    video.addEventListener("ratechange", () => {
      $$("[data-speed]", block).forEach((item) => {
        item.classList.toggle("is-active", Number(item.getAttribute("data-speed")) === video.playbackRate);
      });
    });
  });

  /* Pratinjau unggahan foto / video */
  $$("[data-upload]").forEach((card) => {
    const input = $("input[type=file]", card);
    const preview = $(".upload-preview", card);
    const empty = $(".upload-empty", card);
    if (!input || !preview) return;
    input.addEventListener("change", () => {
      const file = input.files && input.files[0];
      if (!file) return;
      const url = URL.createObjectURL(file);
      if (card.getAttribute("data-upload") === "video") {
        const video = $("video", preview);
        if (video) {
          video.src = url;
          video.load();
        }
      } else {
        const img = $("img", preview);
        if (img) img.src = url;
      }
      preview.hidden = false;
      if (empty) empty.hidden = true;
      card.classList.add("has-file");
    });
  });

  /* Zoom + geser gambar */
  const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

  function createZoomer(stage) {
    if (!stage) return null;
    const img = $("img", stage);
    if (!img) return null;
    const root = stage.closest(".zoom") || stage.closest("dialog") || stage.parentElement;
    const level = $("[data-zoom-level]", root);
    const state = { scale: 1, x: 0, y: 0 };
    let pointer = null;

    const apply = () => {
      img.style.transform = `translate(${state.x}px, ${state.y}px) scale(${state.scale})`;
      if (level) level.textContent = Math.round(state.scale * 100) + "%";
    };

    const limits = () => ({
      x: Math.max(0, (img.clientWidth * state.scale - stage.clientWidth) / 2),
      y: Math.max(0, (img.clientHeight * state.scale - stage.clientHeight) / 2),
    });

    const enforce = () => {
      const max = limits();
      state.x = clamp(state.x, -max.x, max.x);
      state.y = clamp(state.y, -max.y, max.y);
    };

    const zoomAt = (nextScale, clientX, clientY) => {
      const scale = clamp(nextScale, 1, 6);
      if (scale === state.scale) return;
      if (scale === 1) {
        state.x = 0;
        state.y = 0;
      } else {
        const rect = stage.getBoundingClientRect();
        const ox = clientX != null ? clientX - rect.left - rect.width / 2 : 0;
        const oy = clientY != null ? clientY - rect.top - rect.height / 2 : 0;
        const ratio = scale / state.scale;
        state.x = (state.x - ox) * ratio + ox;
        state.y = (state.y - oy) * ratio + oy;
      }
      state.scale = scale;
      enforce();
      apply();
    };

    const reset = () => {
      state.scale = 1;
      state.x = 0;
      state.y = 0;
      apply();
    };

    stage.addEventListener("wheel", (event) => {
      event.preventDefault();
      zoomAt(state.scale * Math.exp(-event.deltaY * 0.0015), event.clientX, event.clientY);
    }, { passive: false });

    stage.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      pointer = { id: event.pointerId, x: event.clientX, y: event.clientY };
      stage.setPointerCapture(event.pointerId);
    });

    stage.addEventListener("pointermove", (event) => {
      if (!pointer || pointer.id !== event.pointerId || state.scale === 1) return;
      state.x += event.clientX - pointer.x;
      state.y += event.clientY - pointer.y;
      pointer.x = event.clientX;
      pointer.y = event.clientY;
      enforce();
      apply();
    });

    const endPointer = (event) => {
      if (pointer && pointer.id === event.pointerId) pointer = null;
    };
    stage.addEventListener("pointerup", endPointer);
    stage.addEventListener("pointercancel", endPointer);

    stage.addEventListener("dblclick", () => {
      if (state.scale > 1) reset();
      else zoomAt(2.5);
    });

    $$("[data-zoom-in]", root).forEach((b) => b.addEventListener("click", () => zoomAt(state.scale * 1.35)));
    $$("[data-zoom-out]", root).forEach((b) => b.addEventListener("click", () => zoomAt(state.scale / 1.35)));
    $$("[data-zoom-reset]", root).forEach((b) => b.addEventListener("click", reset));
    $$("[data-zoom-expand]", root).forEach((b) => b.addEventListener("click", () => {
      if (stage.requestFullscreen) stage.requestFullscreen().catch(() => {});
    }));

    img.addEventListener("dragstart", (event) => event.preventDefault());
    reset();
    return { reset };
  }

  $$(".zoom").forEach((root) => createZoomer($("[data-zoom-stage]", root)));

  /* Dialog pratinjau gambar tanya jawab */
  const dialog = $("#zoom-dialog");
  if (dialog && typeof dialog.showModal === "function") {
    const stage = $("[data-zoom-dialog-stage]", dialog);
    const img = $("img", dialog);
    const zoomer = stage ? createZoomer(stage) : null;

    $$("[data-zoom-src]").forEach((trigger) => {
      trigger.addEventListener("click", () => {
        const src = trigger.getAttribute("data-zoom-src");
        if (!src || !img) return;
        img.src = src;
        dialog.showModal();
        if (zoomer) zoomer.reset();
      });
    });

    $$("[data-zoom-close]", dialog).forEach((button) => button.addEventListener("click", () => dialog.close()));
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) dialog.close();
    });
  }

  /* Pratinjau nilai tashih */
  $$("[data-review-form]").forEach((form) => {
    const output = $("[data-score-preview]", form);
    const notes = $("textarea[name=catatan_guru]", form);
    if (!output) return;
    const mode = form.getAttribute("data-mode");
    const auto = Number(form.getAttribute("data-auto") || 0);
    const max = Number(form.getAttribute("data-max") || 0);

    const update = () => {
      if (mode === "practice") {
        const value = Number($(".js-score", form)?.value);
        output.textContent = Number.isFinite(value) && value > 0 ? Math.round(value) : "—";
        return;
      }
      const essays = $$(".js-essay-score", form);
      let manual = 0;
      let filled = false;
      essays.forEach((input) => {
        const value = Number(input.value);
        if (input.value !== "" && Number.isFinite(value)) {
          filled = true;
          manual += clamp(value, 0, Number(input.getAttribute("max") || 0));
        }
      });
      if (!filled && essays.length) {
        output.textContent = "—";
        return;
      }
      output.textContent = max > 0 ? Math.round(((auto + manual) / max) * 100) : "—";
    };

    $$("input[type=number]", form).forEach((input) => input.addEventListener("input", update));
    update();

    $$("[data-note]", form).forEach((chip) => {
      chip.addEventListener("click", () => {
        if (!notes) return;
        const text = chip.getAttribute("data-note") || "";
        const separator = notes.value.trim() ? "\n" : "";
        if (!notes.value.includes(text)) notes.value = notes.value.trimEnd() + separator + text;
        notes.focus();
      });
    });
  });

  /* Pembaca PDF view-only (pdf.js lokal) */
  $$("[data-pdf-viewer]").forEach((root) => {
    const src = root.getAttribute("data-src");
    const stage = $("[data-pdf-stage]", root);
    const label = $("[data-pdf-page]", root);
    const prev = $("[data-pdf-prev]", root);
    const next = $("[data-pdf-next]", root);
    if (!src || !stage || !label) return;

    const fail = () => {
      stage.textContent = "";
      const box = document.createElement("p");
      box.className = "pdf-error";
      box.textContent = "Modul tidak dapat dimuat. ";
      const link = document.createElement("a");
      link.href = src;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = "Buka modul di tab baru";
      box.appendChild(link);
      stage.appendChild(box);
      label.textContent = "—";
    };

    (async () => {
      try {
        const pdfjs = await import("/static/vendor/pdfjs/pdf.min.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc = "/static/vendor/pdfjs/pdf.worker.min.mjs";
        const doc = await pdfjs.getDocument({ url: src, withCredentials: true }).promise;
        const canvas = document.createElement("canvas");
        canvas.className = "pdf-canvas";
        canvas.setAttribute("role", "img");
        stage.textContent = "";
        stage.appendChild(canvas);
        let pageNo = 1;
        let busy = false;
        let queued = false;
        let lastWidth = 0;

        const render = async () => {
          if (busy) { queued = true; return; }
          busy = true;
          do {
            queued = false;
            try {
              const page = await doc.getPage(pageNo);
              const dpr = Math.min(2, window.devicePixelRatio || 1);
              const base = page.getViewport({ scale: 1 });
              const usable = Math.max(260, stage.clientWidth - 42);
              const scale = (usable / base.width) * dpr;
              const viewport = page.getViewport({ scale });
              canvas.width = Math.floor(viewport.width);
              canvas.height = Math.floor(viewport.height);
              canvas.style.maxWidth = Math.floor(viewport.width / dpr) + "px";
              canvas.setAttribute("aria-label", `Halaman ${pageNo} dari ${doc.numPages}`);
              await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
              label.textContent = `${pageNo} / ${doc.numPages}`;
              if (prev) prev.disabled = pageNo <= 1;
              if (next) next.disabled = pageNo >= doc.numPages;
              lastWidth = stage.clientWidth;
            } catch (err) {
              console.warn("PDF render gagal", err);
            }
          } while (queued);
          busy = false;
        };

        if (prev) prev.addEventListener("click", () => { if (pageNo > 1) { pageNo -= 1; render(); } });
        if (next) next.addEventListener("click", () => { if (pageNo < doc.numPages) { pageNo += 1; render(); } });

        let resizeTimer = null;
        new ResizeObserver(() => {
          if (busy || Math.abs(stage.clientWidth - lastWidth) < 8) return;
          clearTimeout(resizeTimer);
          resizeTimer = setTimeout(render, 220);
        }).observe(stage);

        await render();
      } catch (err) {
        console.warn("PDF gagal dimuat", err);
        fail();
      }
    })();
  });

  /* Cetak sertifikat */
  $$("[data-print]").forEach((button) => button.addEventListener("click", () => window.print()));

  /* Salin kredensial */
  $$("[data-copy]").forEach((element) => {
    element.title = "Klik untuk menyalin";
    element.addEventListener("click", async () => {
      const value = element.getAttribute("data-copy") || element.textContent;
      try {
        await navigator.clipboard.writeText(value);
        const before = element.textContent;
        element.textContent = "Disalin ✓";
        setTimeout(() => { element.textContent = before; }, 1400);
      } catch {
        /* clipboard tidak tersedia */
      }
    });
  });

  /* Hapus pesan dari URL setelah ditampilkan */
  if (window.location.search.includes("ok=") || window.location.search.includes("err=")) {
    const url = new URL(window.location.href);
    url.searchParams.delete("ok");
    url.searchParams.delete("err");
    window.history.replaceState({}, "", url.pathname + (url.search ? url.search : "") + url.hash);
  }
})();

/* Qalam Studio — interaksi toko tanpa dependensi. */
(function () {
  "use strict";

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* Jumlah barang */
  $$(".product-buy").forEach((form) => {
    const display = $("[data-qty-display]", form);
    const input = $("[data-qty-value]", form);
    if (!display || !input) return;
    let value = 1;
    const render = () => {
      display.textContent = String(value);
      input.value = String(value);
    };
    $$("[data-qty-step]", form).forEach((button) => {
      button.addEventListener("click", () => {
        value = Math.max(1, Math.min(10, value + Number(button.getAttribute("data-qty-step"))));
        render();
      });
    });
  });

  /* Harga mengikuti varian */
  $$("[data-variant-select]").forEach((select) => {
    const form = select.closest("form");
    const price = form && $(".product-price", form.parentElement);
    if (!price) return;
    const base = price.getAttribute("data-base") || price.textContent;
    select.addEventListener("change", () => {
      const option = select.options[select.selectedIndex];
      const value = option && option.getAttribute("data-price");
      if (!value) {
        price.textContent = base;
        return;
      }
      price.textContent = "Rp " + Number(value).toLocaleString("id-ID");
    });
  });

  /* Tukar foto utama */
  const mainPhoto = $("[data-main-photo]");
  if (mainPhoto) {
    $$("[data-photo]").forEach((button) => {
      button.addEventListener("click", () => {
        mainPhoto.src = button.getAttribute("data-photo");
        $$("[data-photo]").forEach((item) => item.classList.toggle("is-active", item === button));
      });
    });
  }

  /* Alamat hanya bila dikirim */
  const metodeInputs = $$("[data-metode]");
  const alamatField = $("[data-alamat]");
  if (metodeInputs.length && alamatField) {
    const textarea = $("textarea", alamatField);
    const sync = () => {
      const picked = metodeInputs.find((input) => input.checked);
      const kirim = !picked || picked.value === "kirim";
      alamatField.hidden = !kirim;
      if (textarea) textarea.required = kirim;
    };
    metodeInputs.forEach((input) => input.addEventListener("change", sync));
    sync();
  }
})();

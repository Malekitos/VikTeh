export function initContactModal() {
    const modal = document.querySelector<HTMLElement>("#contact-modal");
    const form = modal?.querySelector<HTMLFormElement>("form");
    const submitButton = form?.querySelector<HTMLButtonElement>("button[type='submit']");
    const status = modal?.querySelector<HTMLElement>("[data-contact-status]");
    if (!modal || !form || !submitButton || !status || modal.dataset.initialized) return;
    modal.dataset.initialized = "true";

    let submitting = false;
    let previousOverflow = "";
    let opener: HTMLElement | null = null;
    const submitLabel = submitButton.textContent;

    function openModal(event: Event) {
        if (!modal || modal.getAttribute("aria-hidden") === "false") return;
        opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
        previousOverflow = document.body.style.overflow;
        modal.classList.remove("hidden");
        modal.classList.add("flex");
        modal.setAttribute("aria-hidden", "false");
        document.body.style.overflow = "hidden";
        modal.querySelector<HTMLInputElement>("input")?.focus();
    }

    function closeModal() {
        if (!modal || modal.getAttribute("aria-hidden") === "true") return;
        modal.classList.add("hidden");
        modal.classList.remove("flex");
        modal.setAttribute("aria-hidden", "true");
        document.body.style.overflow = previousOverflow;
        opener?.focus();
    }

    document.querySelectorAll("[data-open-contact-modal]").forEach((button) => {
        button.addEventListener("click", openModal);
    });
    modal.querySelector("#close-contact-modal")?.addEventListener("click", closeModal);
    modal.addEventListener("click", (event) => {
        if (event.target === modal) closeModal();
    });
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") closeModal();
    });

    form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (submitting || !form.reportValidity()) return;

        const fields = new FormData(form);
        const payload = {
            name: String(fields.get("name") ?? "").trim(),
            phone: String(fields.get("phone") ?? "").trim(),
            email: String(fields.get("email") ?? "").trim(),
            message: String(fields.get("message") ?? "").trim(),
        };
        if (Object.values(payload).some((value) => !value)) {
            status.textContent = form.dataset.invalid ?? "";
            return;
        }

        submitting = true;
        submitButton.disabled = true;
        submitButton.textContent = form.dataset.sending ?? "";
        form.setAttribute("aria-busy", "true");
        status.textContent = "";
        // Keep the submitted values unchanged until the request finishes.
        const controls = form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
        controls.forEach((control) => { control.readOnly = true; });
        const controller = new AbortController();
        const timeout = window.setTimeout(() => controller.abort(), 15000);

        try {
            const response = await fetch("/api/contact", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload),
                signal: controller.signal,
            });
            if (!response.ok) {
                status.textContent = response.status === 400
                    ? form.dataset.invalid ?? ""
                    : form.dataset.error ?? "";
                return;
            }
            const result: unknown = await response.json();
            if (!result || typeof result !== "object" || !("ok" in result) || result.ok !== true) {
                throw new Error("Unexpected contact response");
            }
            form.reset();
            status.textContent = form.dataset.success ?? "";
        } catch {
            status.textContent = form.dataset.error ?? "";
        } finally {
            window.clearTimeout(timeout);
            submitting = false;
            submitButton.disabled = false;
            submitButton.textContent = submitLabel;
            controls.forEach((control) => { control.readOnly = false; });
            form.removeAttribute("aria-busy");
        }
    });
}

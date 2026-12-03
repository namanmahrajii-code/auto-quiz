if (window.__quizCleanup) {
  window.__quizCleanup();
}

(() => {
  let isRunning = false;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function updateStatus(text, done = false) {
    chrome.runtime.sendMessage({ type: "STATUS", text });
    if (done) chrome.runtime.sendMessage({ type: "DONE" });
  }

  function norm(str) {
    return (str || "").toLowerCase().replace(/\s+/g, " ").trim();
  }

  function getOptionText(el) {
    const isChoice =
      (el.tagName === "INPUT" && (el.type === "radio" || el.type === "checkbox")) ||
      el.getAttribute("role") === "radio" ||
      el.getAttribute("role") === "checkbox";

    if (isChoice) {
      if (el.id) {
        const lbl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
        if (lbl && lbl.innerText.trim()) return lbl.innerText.trim();
      }

      // Walk all the way up until we hit the container holding multiple options
      let parent = el.parentElement;
      let bestText = "";
      while (parent && parent !== document.body) {
        const choicesInside = parent.querySelectorAll(
          'input[type="radio"], input[type="checkbox"], [role="radio"], [role="checkbox"]'
        ).length;
        if (choicesInside > 1) break;

        let txt = parent.innerText?.replace(/\s+/g, " ").trim() || "";
        if (!txt) {
          const img = parent.querySelector("img[alt]");
          if (img?.alt) txt = img.alt.trim();
        }
        if (txt.length > 0 && txt.length < 400) {
          bestText = txt;
        }
        parent = parent.parentElement;
      }
      if (bestText) return bestText;
    }

    return (
      el.innerText?.trim() ||
      el.getAttribute("aria-label") ||
      (el.type !== "radio" && el.type !== "checkbox" ? el.value : "") ||
      ""
    );
  }

  function scanPage() {
    document.querySelectorAll("[data-ai-id]").forEach((el) => el.removeAttribute("data-ai-id"));

    const selector = [
      'input[type="radio"]',
      'input[type="checkbox"]',
      'input[type="text"]',
      'input[type="number"]',
      "textarea",
      "select",
      "button",
      'input[type="submit"]',
      '[role="radio"]',
      '[role="checkbox"]'
    ].join(",");

    const elements = Array.from(document.querySelectorAll(selector)).filter((el) => {
      if (el.closest("nav, header, footer")) return false;
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && !el.disabled;
    });

    const items = [];
    const optionRegistry = [];
    let choiceCounter = 0;

    elements.forEach((el, idx) => {
      const cleanText = getOptionText(el).replace(/\s+/g, " ").trim().slice(0, 250);

      if (/^\d{1,3}$/.test(cleanText)) return;
      if (/^(question paper|report error)$/i.test(cleanText)) return;

      const id = `el_${idx}`;
      el.setAttribute("data-ai-id", id);

      const type = el.type || el.getAttribute("role") || "";
      const isChoice = type === "radio" || type === "checkbox";

      if (isChoice) {
        choiceCounter++;
        optionRegistry.push({ id, el, optionNumber: choiceCounter, text: cleanText });
        items.push({
          id,
          tag: el.tagName.toLowerCase(),
          type,
          optionNumber: choiceCounter,
          text: cleanText
        });
      } else {
        items.push({
          id,
          tag: el.tagName.toLowerCase(),
          type,
          text: cleanText
        });
      }
    });

    const clone = document.body.cloneNode(true);
    clone.querySelectorAll("nav, header, footer").forEach((n) => n.remove());
    const pageText = clone.innerText.replace(/\s+/g, " ").trim().slice(0, 4000);

    return { pageText, items, optionRegistry };
  }

  function setNativeValue(el, value) {
    const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function reliableClick(el) {
    el.scrollIntoView({ behavior: "smooth", block: "center" });

    const targetInput =
      el.tagName === "INPUT"
        ? el
        : el.querySelector('input[type="radio"], input[type="checkbox"]') ||
          (el.htmlFor ? document.getElementById(el.htmlFor) : null);

    const rowTarget = targetInput?.closest("label") || targetInput?.parentElement || el;

    ["mousedown", "mouseup", "click"].forEach((evt) => {
      rowTarget.dispatchEvent(new MouseEvent(evt, { bubbles: true, cancelable: true, view: window }));
    });

    if (targetInput && !targetInput.checked) {
      targetInput.click();
      targetInput.checked = true;
      targetInput.dispatchEvent(new Event("input", { bubbles: true }));
      targetInput.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function hasSelectedAnswer() {
    return Boolean(
      document.querySelector('input[type="radio"]:checked, input[type="checkbox"]:checked, [aria-checked="true"]')
    );
  }

  function resolveBestOptionElement(targetId, expectedText, optionNumber, optionRegistry) {
    const targetNorm = norm(expectedText);

    if (targetNorm) {
      const exactMatch = optionRegistry.find((opt) => norm(opt.text) === targetNorm);
      if (exactMatch) return exactMatch.el;

      const partialMatch = optionRegistry.find(
        (opt) =>
          (norm(opt.text).length > 1 && targetNorm.includes(norm(opt.text))) ||
          (targetNorm.length > 1 && norm(opt.text).includes(targetNorm))
      );
      if (partialMatch) return partialMatch.el;
    }

    // Fallback by 1-based option position (Option 1, 2, 3, 4) if text had symbols/images
    if (optionNumber && optionRegistry[optionNumber - 1]) {
      return optionRegistry[optionNumber - 1].el;
    }

    return targetId ? document.querySelector(`[data-ai-id="${targetId}"]`) : null;
  }

  async function askLLM(apiKey, model, pageText, items) {
    const prompt = `You are a subject-matter expert solving an academic exam question. Think carefully before answering.
Return ONLY valid JSON:
{
  "reasoning": "1-2 sentences proving the exact answer",
  "actions": [
    { "id": "el_0", "action": "click", "optionNumber": 1, "optionText": "exact text of the correct option" }
  ],
  "submitId": "el_6",
  "finished": false
}

Strict Rules:
- Read the question and all options carefully. Check for words like NOT, INCORRECT, EXCEPT, HIGHEST, LOWEST.
- Put the exact winning option's text in "optionText" and its 1-based position (1, 2, 3, or 4) in "optionNumber".
- For text/numeric inputs, use {"id": "el_x", "action": "type", "value": "exact answer"}.
- For "submitId", pick ONLY "Save & Next" or "Next" (NEVER "Clear Response" or "Mark for Review"). Pick "Submit" ONLY if no Next button exists.
- Set "finished": true ONLY if the quiz is already submitted.

PAGE TEXT:
${pageText}

ELEMENTS:
${JSON.stringify(items)}`;

    const isGroq = apiKey.startsWith("gsk_");

    while (isRunning) {
      let res, data;

      if (isGroq) {
        const groqModel = model.startsWith("gemini") ? "openai/gpt-oss-120b" : model;
        res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`
          },
          body: JSON.stringify({
            model: groqModel,
            messages: [{ role: "user", content: prompt }],
            response_format: { type: "json_object" },
            ...(groqModel.includes("gpt-oss") ? { reasoning_effort: "high" } : {}),
            temperature: 0.0
          })
        });
        data = await res.json();
      } else {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: "application/json", temperature: 0.0 }
          })
        });
        data = await res.json();
      }

      if (res.status === 429 || res.status === 503 || res.status === 500) {
        const retryHeader = res.headers.get("retry-after");
        const msg = data.error?.message || "";
        const match = msg.match(/try again in\s+([\d.]+)s|retry in\s+([\d.]+)s/i);
        const parsedSec = retryHeader ? parseFloat(retryHeader) : parseFloat(match?.[1] || match?.[2] || "8");
        const waitSec = Math.ceil(parsedSec) + 2;

        for (let s = waitSec; s > 0 && isRunning; s--) {
          updateStatus(`Server busy (${res.status}). Waiting ${s}s...`);
          await sleep(1000);
        }
        continue;
      }

      if (!res.ok) throw new Error(data.error?.message || "API Error");

      const raw = isGroq
        ? data.choices?.[0]?.message?.content
        : data.candidates?.[0]?.content?.parts?.[0]?.text;

      return JSON.parse(raw);
    }
  }

  async function waitForQuestionChange(previousText) {
    for (let i = 0; i < 16 && isRunning; i++) {
      await sleep(300);
      const currentText = document.body.innerText.replace(/\s+/g, " ").trim().slice(0, 1500);
      if (currentText !== previousText) return true;
    }
    return false;
  }

  async function runLoop(apiKey, model, autoSubmit) {
    isRunning = true;
    let step = 1;

    while (isRunning && step <= 120) {
      try {
        updateStatus(`Step ${step}: Scanning...`);
        const { pageText, items, optionRegistry } = scanPage();
        const prevSnapshot = document.body.innerText.replace(/\s+/g, " ").trim().slice(0, 1500);

        updateStatus(`Step ${step}: Solving...`);
        const plan = await askLLM(apiKey, model, pageText, items);
        if (!isRunning || !plan) break;

        if (plan.finished) {
          updateStatus("Quiz completed!", true);
          isRunning = false;
          break;
        }

        let isTextEntry = false;
        for (const act of plan.actions || []) {
          if (!isRunning) break;
          if (act.action === "type") {
            const el = document.querySelector(`[data-ai-id="${act.id}"]`);
            if (el) {
              el.focus();
              setNativeValue(el, act.value);
              isTextEntry = true;
            }
          } else {
            const targetEl = resolveBestOptionElement(
              act.id,
              act.optionText,
              act.optionNumber,
              optionRegistry
            );
            if (targetEl) reliableClick(targetEl);
          }
          await sleep(300);
        }

        if (!isTextEntry && !hasSelectedAnswer()) {
          updateStatus(`Step ${step}: Option select nahi hua, retrying...`);
          await sleep(1000);
          continue;
        }

        if (!autoSubmit) {
          updateStatus("Verified answer selected.", true);
          isRunning = false;
          break;
        }

        let submitEl = plan.submitId ? document.querySelector(`[data-ai-id="${plan.submitId}"]`) : null;
        if (!submitEl || /clear|review/i.test(submitEl.innerText || "")) {
          submitEl = Array.from(document.querySelectorAll("button, input[type='submit']")).find((b) =>
            /save\s*&?\s*next|^next$/i.test(b.innerText?.trim() || b.value || "")
          );
        }

        if (submitEl) {
          updateStatus(`Step ${step}: Saving & Next...`);
          submitEl.click();
          await waitForQuestionChange(prevSnapshot);
          await sleep(400);
          step++;
        } else {
          updateStatus("Next button nahi mila (last question). Stopped.", true);
          isRunning = false;
          break;
        }
      } catch (err) {
        updateStatus(`Error: ${err.message}`, true);
        isRunning = false;
        break;
      }
    }
  }

  const messageListener = (msg) => {
    if (msg.action === "START_SOLVE" && !isRunning) {
      runLoop(msg.apiKey, msg.model, msg.autoSubmit);
    } else if (msg.action === "STOP_SOLVE") {
      isRunning = false;
    }
  };

  chrome.runtime.onMessage.addListener(messageListener);
  window.__quizCleanup = () => {
    isRunning = false;
    chrome.runtime.onMessage.removeListener(messageListener);
  };
})();
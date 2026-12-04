// Lập hàng đợi từ kịch bản và danh sách ảnh người dùng đã chọn.
const StoryPlanner = (() => {
  const TIME = "\\d{1,2}:\\d{2}(?::\\d{2})?(?:[.,]\\d+)?";
  const TIME_RANGE = new RegExp(`\\[\\s*(${TIME})\\s*[-–—]\\s*(${TIME})\\s*\\]`);
  const TIME_TOKEN = new RegExp(`^${TIME}$`);
  const DURATION_NUMBER = `(?:${TIME}|\\d+(?:[.,]\\d+)?)`;
  const DURATION_UNIT = "(?:seconds?|secs?|s|giay|minutes?|mins?|m|phut)";
  const DURATION_RANGE = "(?:[-–—]|to\\b|den\\b|toi\\b)";
  const DURATION_VALUE = new RegExp(
    `^(${DURATION_NUMBER})(?:[\\s-]*(${DURATION_UNIT})\\b)?` +
    `(?:\\s*${DURATION_RANGE}\\s*(${DURATION_NUMBER})(?:[\\s-]*(${DURATION_UNIT})\\b)?)?(?=$|[\\s.!?,;)])`,
  );
  const DURATION_LABEL = /^(?:(?:(?:target|total|requested|desired|overall|final|output|video|short)\s+)*(?:duration|run\s*time|length)|(?:tong\s+)?(?:thoi luong|do dai)(?:\s+(?:video|clip|tong|muc tieu))?)\s*(?:[:=]|la\b|is\b)\s*/;
  const DURATION_REQUESTS = [
    /^(?:please\s+)?(?:make|create|produce|render)\s+(?:it|(?:(?:a|the)\s+)?(?:final\s+)?(?:video|short|film))\s+(?:exactly\s+)?/,
    /^(?:the\s+)?(?:final\s+)?(?:video|short|film)\s+(?:should|must|needs to)\s+(?:be|run for|last)\s+(?:exactly\s+)?/,
    /^(?:(?:hay|vui long)\s+)?(?:(?:lam|dung|tao)\s+(?:mot\s+)?(?:video|clip|phim)|(?:video|clip|phim)\s+(?:can|phai))\s+(?:(?:dai|trong)\s+)*/,
  ];
  const DURATION_OUTPUT_REQUEST = /^(?:please\s+)?(?:make|create|produce|render)\s+(?:this\s+)?(?:a|the)\s+(.+?)\s+(?:video|short|film)\b/;
  const DURATION_STATEMENT = /^(?:video|clip|phim)\s+dai\s+(.+?)\.?$/;
  const MEDIA_TAG = /\[\s*(IMAGE|VIDEO(?:\s*[-–—]\s*Image-to-Video)?)\s*\]/i;
  const REF_LINE = /^\s*(?:[-*]\s*)?\[\s*ref\s*\d*\s*:\s*(.+?)\s*\]\s*$/i;
  const LOCK_KIT_OPEN = /^\s*={3,}\s*\[([^\]]+)\]\s*={3,}(.*)$/;
  const LOCK_KIT_CLOSE = /^\s*={3,}\s*$/;
  const BANNED_SAFETY_SUBSTRINGS = [
    "blood", "corpse", "dead", "kill", "strangle", "choke", "drown",
    "hang", "suicide", "gore", "wound", "demon", "possessed",
  ];
  const MARKDOWN_LINK = /(!?)\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|([^\n)]+?))\s*\)/g;
  const IMAGE_EXT = /\.(?:png|jpe?g|webp|gif|avif|bmp|heic|heif)$/i;
  const CAMERA_MOVE = /^(?:(?:the|a|camera|very|slow(?:ly)?|fast|subtle|gentle|lateral|smooth(?:ly)?|then)\s+)*(?:doll(?:y|ies)[ -](?:in|out|forward|back)|pull(?:s)?[ -]back|(?:slides?|tilts?|pans?) (?:to|up|down|left|right|across)|orbits? around|rack focus|handheld breathing|locked camera)\b/i;

  const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
  const styleText = (value) => clean(value).replace(/^\[STYLE\]\s*[.:-]?\s*/i, "");
  const fold = (value) => clean(value).normalize("NFD").replace(/\p{M}/gu, "")
    .toLowerCase().replace(/đ/g, "d");
  const linesOf = (text) => String(text ?? "").replace(/^\uFEFF/, "").split(/\r?\n/);
  const normalizePath = (text) => String(text).trim().replace(/\\/g, "/").replace(/^\.\//, "");
  const fileName = (text) => normalizePath(text).split("/").pop();
  const stem = (text) => fileName(text).replace(IMAGE_EXT, "");
  const nameKey = (text) => normalizePath(text).normalize("NFC").toLowerCase();
  const stripRefBrackets = (value) => clean(value).replace(/^\[+/, "").replace(/\]+$/, "").trim();
  const normRefKey = (value) => fold(stripRefBrackets(value)).replace(/[^a-z0-9]+/g, " ").trim();
  const normalizeRefName = (value) => stripRefBrackets(value);
  const textList = (value) => Array.isArray(value) &&
    value.every((entry) => typeof entry === "string" && clean(entry));

  function expandRefNames(values) {
    const out = [];
    for (const raw of values || []) {
      const text = clean(raw);
      if (!text) continue;
      const bracketed = [...text.matchAll(/\[([^\]]+)\]/g)].map((m) => clean(m[1])).filter(Boolean);
      if (bracketed.length && !clean(text.replace(/\[[^\]]+\]/g, ""))) {
        out.push(...bracketed);
      } else {
        out.push(stripRefBrackets(text));
      }
    }
    return out.filter(Boolean);
  }

  function inferRoleFromName(name, prompt = "") {
    const text = fold(`${name} ${prompt}`);
    if (/\bv[1-4]\b|establishing|reverse|high|low|room|phong|corridor|hanh lang|alley|hem|stair|cau thang|house|nha|market|cho|location|setting|boi canh|cabin|exterior|interior/.test(text)) {
      return "location";
    }
    if (/character|portrait|sheet|nhan vat|entity|anchor|landlord|chu tro|woman|man|girl|boy|mother|entranced|figure|silhouette|vendor|shipper|driver/.test(text)) {
      return "character";
    }
    return "object";
  }

  function findGeneratedAsset(query, candidates) {
    const stripped = stripRefBrackets(query);
    if (!stripped || !candidates.length) return null;
    const exactKey = nameKey(stripped);
    const exact = candidates.filter((asset) => nameKey(asset.name) === exactKey);
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return null;

    const folded = normRefKey(stripped);
    if (!folded) return null;
    const foldedMatches = candidates.filter((asset) => normRefKey(asset.name) === folded);
    if (foldedMatches.length === 1) return foldedMatches[0];
    if (foldedMatches.length > 1) return null;

    // Khớp theo mã góc (V1-V4) hoặc tập từ khóa nếu duy nhất một ảnh khớp.
    const queryWords = folded.split(" ").filter(Boolean);
    const angleOnly = /^v[1-4]$/.test(folded) ? folded : "";
    if (angleOnly) {
      const angleMatches = candidates.filter((asset) =>
        normRefKey(asset.name).split(" ").includes(angleOnly)
      );
      if (angleMatches.length === 1) return angleMatches[0];
    }

    const tokenMatches = candidates.filter((asset) => {
      const assetWords = normRefKey(asset.name).split(" ").filter(Boolean);
      if (!assetWords.length) return false;
      const queryInAsset = queryWords.every((word) => assetWords.includes(word));
      const assetInQuery = assetWords.length >= 2 && assetWords.every((word) => queryWords.includes(word));
      return queryInAsset || assetInQuery;
    });
    return tokenMatches.length === 1 ? tokenMatches[0] : null;
  }
  const referenceRoles = {
    character: "Nhân vật",
    location: "Bối cảnh",
    object: "Đạo cụ",
  };

  function splitRefs(value) {
    const brackets = [...String(value).matchAll(/\[([^\]]+)\]/g)].map((match) => clean(match[1]));
    return brackets.length ? brackets : String(value).split(/[;,|]/).map(clean).filter(Boolean);
  }

  function referencesIn(line) {
    const direct = line.match(REF_LINE);
    if (direct) return [{ name: clean(direct[1]), library: true }];
    const labeled = line.match(/(?:^|\|)\s*(?:[-*]\s*)?(?:ref(?:erences?)?|tham chiếu)\s*:\s*(.+)$/i);
    const names = labeled ? labeled[1].replace(MARKDOWN_LINK, "") : "";
    const references = splitRefs(names).map((name) => ({ name, library: true }));
    for (const link of line.matchAll(MARKDOWN_LINK)) {
      const destination = (link[3] ?? link[4]).replace(/\s+["'][^"']*["']$/, "");
      const library = /^flow:/i.test(destination);
      const name = library ? destination.replace(/^flow:(?:\/\/)?/i, "") : destination;
      if (link[1] || library || IMAGE_EXT.test(name)) {
        references.push({ name, library, libraryOnly: library, alias: clean(link[2]) });
      }
    }
    return references;
  }

  function makeInventory(files = []) {
    const assets = [];
    const aliases = new Map();

    function add(name, source, details) {
      const entry = { id: `ref-${assets.length + 1}`, name, source, ...details };
      assets.push(entry);
      return entry;
    }

    for (const file of files) {
      if (!file?.name || !(file.type?.startsWith("image/") || (!file.type && IMAGE_EXT.test(file.name)))) {
        throw new Error(`Tệp không phải ảnh: ${file?.name || "không rõ tên"}.`);
      }
      add(file.name, "local", { file });
    }

    function resolve(reference, { declare = false, exact = false, allowGeneratedFuzzy = false } = {}) {
      let name = String(reference.name).trim();
      if (allowGeneratedFuzzy) name = stripRefBrackets(name);
      if (!name) throw new Error("Tên ảnh tham chiếu đang để trống.");
      try {
        name = decodeURIComponent(name);
      } catch (_) {
        // Ký tự % cũng có thể là một phần hợp lệ của tên tệp.
      }
      if (/^(?:[a-z][\w+.-]*:\/\/|data:|blob:)/i.test(name)) {
        throw new Error(`Hãy chọn tệp ảnh trên máy cho tham chiếu “${name}”.`);
      }
      const key = nameKey(name);
      const available = reference.libraryOnly ? assets.filter((asset) => asset.source === "library") : assets;
      const matching = available.filter((asset) => {
        const assetPath = asset.file?.webkitRelativePath || asset.name;
        return nameKey(assetPath) === key || nameKey(asset.name) === key;
      });
      const fuzzyGen = !matching.length && (allowGeneratedFuzzy || !exact)
        ? findGeneratedAsset(name, available.filter((asset) => asset.source === "generated"))
        : null;
      const aliasMatches = exact ? [] : available.filter((asset) => aliases.get(asset.id)?.has(fold(name)));
      const fallback = exact ? [] : available.filter((asset) => asset.source === "local" &&
        (fold(asset.name) === fold(fileName(name)) ||
          (!IMAGE_EXT.test(name) && fold(stem(asset.name)) === fold(name))));
      const candidates = matching.length ? matching
        : fuzzyGen ? [fuzzyGen]
        : aliasMatches.length ? aliasMatches : fallback;
      if (candidates.length > 1) {
        throw new Error(`Có nhiều ảnh tên “${name}”. Hãy dùng tên tệp khác nhau hoặc ghi rõ đường dẫn tương đối.`);
      }
      const asset = candidates[0] || (declare && reference.library ? add(name, "library") : null);
      if (!asset) throw new Error(`Chưa chọn ảnh “${name}”.`);
      if (reference.alias) {
        if (!aliases.has(asset.id)) aliases.set(asset.id, new Set());
        aliases.get(asset.id).add(fold(reference.alias));
      }
      return asset.id;
    }

    return { assets, add, resolve };
  }

  function sectionOf(heading) {
    const label = fold(heading);
    if (/^(?:phong cach|style|\[style\])$/.test(label)) return "style";
    if (/^(?:nhan vat|characters?)$/.test(label)) return "characters";
    if (/^(?:boi canh|settings?|locations?)$/.test(label)) return "settings";
    if (/^(?:tao anh tham chieu|generate references)$/.test(label)) return "generatedReferences";
    if (/^(?:tham chieu|references?|ref list)(?:\s|$)/.test(label)) return "references";
    return "";
  }

  function shotHeader(line, heading) {
    const text = heading || line.trim();
    const range = text.match(TIME_RANGE);
    const media = text.match(MEDIA_TAG);
    const sceneHeading = heading && /^(?:canh|scene|shot)(?:\s+\S|\s*[:—–-]\s*\S)/i.test(fold(heading));
    if (!(range && media && (heading || text.startsWith("["))) && !sceneHeading) return null;
    return {
      title: clean(text.split("|")[0].replace(TIME_RANGE, "").replace(MEDIA_TAG, "")),
      mediaType: media ? (media[1].toLowerCase() === "image" ? "image" : "video") : "",
      startTime: range?.[1] || "",
      endTime: range?.[2] || "",
      lines: [],
      refs: referencesIn(text),
    };
  }

  function readSections(markdown) {
    let title = "";
    let section = "";
    let sectionLevel = 0;
    let shot = null;
    let generatedRef = null;
    let lockKitBlock = null;
    let fence = "";
    const text = { style: [], characters: [], settings: [], references: [], generatedReferences: [] };
    const shots = [];

    for (const line of linesOf(markdown)) {
      const marker = line.match(/^\s*(`{3,}|~{3,})/);
      if (marker) {
        const char = marker[1][0];
        if (!fence) fence = char;
        else if (fence === char) fence = "";
        continue;
      }
      if (lockKitBlock) {
        if (LOCK_KIT_CLOSE.test(line)) {
          lockKitBlock = null;
          continue;
        }
        lockKitBlock.lines.push(line);
        continue;
      }
      const lockOpen = line.match(LOCK_KIT_OPEN);
      if (lockOpen) {
        const parentRefs = [...lockOpen[2].matchAll(/\[([^\]]+)\]/g)].map((m) => clean(m[1])).filter(Boolean);
        lockKitBlock = { name: clean(lockOpen[1]), lines: [], headerRefs: parentRefs, isLockKit: true };
        text.generatedReferences.push(lockKitBlock);
        shot = null;
        generatedRef = null;
        continue;
      }
      const headingMatch = !fence && line.match(/^\s{0,3}(#{1,6})\s+(.+?)\s*$/);
      const heading = headingMatch?.[2].replace(/\s+#+$/, "");
      if (heading && section === "generatedReferences" && headingMatch[1].length > sectionLevel) {
        generatedRef = { name: heading, lines: [] };
        text.generatedReferences.push(generatedRef);
        continue;
      }
      const nextShot = shotHeader(line, heading);
      if (nextShot) {
        shot = nextShot;
        section = "";
        generatedRef = null;
        shots.push(shot);
        continue;
      }
      if (heading) {
        section = sectionOf(heading);
        sectionLevel = headingMatch[1].length;
        shot = null;
        generatedRef = null;
        if (!title && headingMatch[1].length === 1) title = heading;
        continue;
      }
      if (shot) shot.lines.push(line);
      else if (generatedRef) generatedRef.lines.push(line);
      else if (section && section !== "generatedReferences") text[section].push(line);
    }
    return { title, shots, ...text };
  }

  function withoutReferences(line) {
    return clean(line.replace(MARKDOWN_LINK, (_, image, label, angle, plain) =>
      image || /^flow:/i.test(angle ?? plain) || IMAGE_EXT.test(angle ?? plain) ? "" : label));
  }

  function readDefinitions(lines, inventory) {
    return lines.map((line) => {
      const plain = withoutReferences(line).replace(/^[-*+]\s+/, "");
      if (!plain || REF_LINE.test(plain)) return null;
      const match = plain.match(/^([^:]+):\s*(.*)$/);
      return {
        name: clean(match?.[1] || plain),
        text: clean(match?.[2] || ""),
        assetIds: referencesIn(line).map((ref) => inventory.resolve(ref, { declare: true })),
      };
    }).filter(Boolean);
  }

  function readShot(shot) {
    const fields = { image: "", video: "", motion: "", characters: "", settings: "", body: "" };
    let field = "body";
    const refs = [...shot.refs];
    for (const line of shot.lines) {
      refs.push(...referencesIn(line));
      if (!withoutReferences(line) || REF_LINE.test(line) ||
          /^\s*(?:[-*]\s*)?(?:ref(?:erences?)?|tham chiếu)\s*:/i.test(line)) continue;
      const match = line.match(/^\s*(?:[-*]\s*)?(?:\*\*)?([^:*]+?)(?:\*\*)?\s*:\s*(?:\*\*)?\s*(.*)$/);
      const key = fold(match?.[1]);
      if (/^(?:anh|image|start frame|khung hinh dau|prompt anh)(?: prompt)?$/.test(key)) field = "image";
      else if (/^(?:video|prompt video|video prompt)$/.test(key)) field = "video";
      else if (/^(?:chuyen dong|motion|camera movement)$/.test(key)) field = "motion";
      else if (/^(?:nhan vat|characters?)$/.test(key)) field = "characters";
      else if (/^(?:boi canh|settings?|locations?)$/.test(key)) field = "settings";
      else if (/^(?:edit|capcut motion|sfx|am thanh)$/.test(key)) continue;
      else {
        fields[field] = clean(`${fields[field]} ${withoutReferences(line)}`);
        continue;
      }
      fields[field] = clean(`${fields[field]} ${withoutReferences(match[2])}`);
    }
    return { ...fields, refs };
  }

  function addStyle(prompt, style) {
    if (!style) return prompt;
    const body = prompt.replace(/^\[STYLE\]\s*[.:-]?\s*/i, "");
    if (fold(body).startsWith(fold(style))) return body;
    return `${style.replace(/[.]$/, "")}. ${body}`;
  }

  function generatedDefinition(block) {
    const fields = readShot({ ...block, refs: [] });
    const type = block.lines.map((line) => line.match(/^\s*Loại\s*:\s*(.+)$/i)?.[1]).find(Boolean);
    const imagePrompt = fields.image || (block.isLockKit ? fields.body : "");
    const role = Object.keys(referenceRoles).find((id) =>
      fold(referenceRoles[id]) === fold(type) || id === fold(type)) ||
      (block.isLockKit ? inferRoleFromName(block.name, imagePrompt) : undefined);
    const basedOn = [...(block.headerRefs || []), ...fields.refs.map(({ name }) => name)];
    return {
      name: block.name, role, imagePrompt,
      basedOn: [...new Set(basedOn)],
    };
  }

  function orderGeneratedDefinitions(definitions) {
    const entries = definitions.map((def, index) => ({
      def,
      index,
      name: typeof def?.name === "string" ? stripRefBrackets(def.name) : "",
      deps: Array.isArray(def?.basedOn) ? expandRefNames(def.basedOn) : [],
    }));
    const ordered = [];
    const remaining = [...entries];
    while (remaining.length) {
      let progressed = false;
      for (let i = 0; i < remaining.length; i++) {
        const item = remaining[i];
        const ready = item.deps.every((dep) => {
          const inOrdered = findGeneratedAsset(dep, ordered.map((e) => ({ name: e.name })));
          if (inOrdered) return true;
          // Nếu ảnh nguồn hoàn toàn không có trong danh sách thì không chặn thứ tự.
          const inRemaining = findGeneratedAsset(dep, remaining.filter((o) => o !== item).map((e) => ({ name: e.name })));
          return !inRemaining;
        });
        if (ready) {
          ordered.push(item);
          remaining.splice(i, 1);
          progressed = true;
          break;
        }
      }
      if (!progressed) {
        ordered.push(...remaining);
        break;
      }
    }
    return ordered.map((entry) => entry.def);
  }

  function addGeneratedReferences(definitions, inventory, style, { allowUnresolved = false, warnings = [] } = {}) {
    const created = [];
    const list = allowUnresolved ? orderGeneratedDefinitions(definitions) : definitions;
    for (const definition of list) {
      const cleanedName = typeof definition?.name === "string" ? stripRefBrackets(definition.name) : "";
      const roleRaw = typeof definition?.role === "string" ? fold(definition.role) : "";
      const role = Object.hasOwn(referenceRoles, roleRaw)
        ? roleRaw
        : Object.keys(referenceRoles).find((id) => fold(referenceRoles[id]) === roleRaw);
      if (!cleanedName ||
          /[\[\]\r\n/\\]|^(?:data|blob):/i.test(cleanedName) ||
          !role ||
          typeof definition.imagePrompt !== "string" || !clean(definition.imagePrompt) ||
          !Array.isArray(definition.basedOn) || !definition.basedOn.every((entry) => typeof entry === "string")) {
        throw new Error("Ảnh tham chiếu tạo mới cần tên, loại, prompt ảnh và danh sách ảnh nguồn hợp lệ.");
      }
      const key = nameKey(cleanedName);
      const foldedKey = normRefKey(cleanedName);
      if (inventory.assets.some((asset) => nameKey(asset.name) === key ||
          (asset.source === "generated" && foldedKey && normRefKey(asset.name) === foldedKey))) {
        throw new Error(`Tên ảnh tham chiếu “${cleanedName}” bị trùng.`);
      }
      const referenceIds = [];
      for (const parent of expandRefNames(definition.basedOn)) {
        const dependency = findGeneratedAsset(parent, created);
        if (!dependency) {
          if (allowUnresolved) {
            warnings.push(`Ảnh ref “${cleanedName}” tham chiếu ảnh nguồn chưa tồn tại: “${parent}”.`);
            continue;
          }
          throw new Error(`Ảnh “${cleanedName}” cần ảnh nguồn “${parent}” được khai báo trước.`);
        }
        if (!referenceIds.includes(dependency.id)) referenceIds.push(dependency.id);
      }
      const asset = inventory.add(cleanedName, "generated", {
        role,
        prompt: addStyle(clean(definition.imagePrompt), style),
        referenceIds,
      });
      created.push(asset);
    }
  }

  function separateMotion(prompt) {
    for (const separator of prompt.matchAll(/[.!?;,]\s+/g)) {
      const motion = prompt.slice(separator.index + separator[0].length);
      if (CAMERA_MOVE.test(motion)) {
        const punctuation = /[.!?]/.test(separator[0][0]) ? 1 : 0;
        return { image: prompt.slice(0, separator.index + punctuation), motion };
      }
    }
    return { image: "", motion: "" };
  }

  function timeSeconds(value) {
    if (!TIME_TOKEN.test(value)) return NaN;
    const parts = value.replace(",", ".").split(":");
    const [seconds, fraction] = parts.pop().split(".");
    if (Number(seconds) >= 60 || (parts.length === 2 && Number(parts[1]) >= 60)) return NaN;
    const wholeSeconds = parts.reduce((total, part) => total * 60 + Number(part), 0) * 60 + Number(seconds);
    return fraction ? Number(`${wholeSeconds}.${fraction}`) : wholeSeconds;
  }

  function readDuration(value, exact = false) {
    const text = value.replace(/^(?:~\s*|(?:about|around|approximately|khoang)\s+)/, "");
    const match = text.match(DURATION_VALUE);
    if (!match || (exact && clean(text.slice(match[0].length)))) return null;
    const [, first, firstUnit, last = first, lastUnit] = match;
    if (!(firstUnit || lastUnit || (TIME_TOKEN.test(first) && TIME_TOKEN.test(last)))) return null;
    const seconds = (token, unit) => {
      if (TIME_TOKEN.test(token)) return timeSeconds(token);
      return Number(token.replace(",", ".")) * (/^(?:m|phut)/.test(unit) ? 60 : 1);
    };
    const minSeconds = seconds(first, firstUnit || lastUnit);
    const maxSeconds = seconds(last, lastUnit || firstUnit);
    return Number.isFinite(minSeconds) && Number.isFinite(maxSeconds) && minSeconds > 0 && maxSeconds >= minSeconds
      ? { minSeconds, maxSeconds }
      : null;
  }

  function extractDurationRequirement(text) {
    let explicitDuration = null;
    let fence = "";
    for (const line of linesOf(text)) {
      const marker = line.match(/^\s*(`{3,}|~{3,})/);
      if (marker) {
        const char = marker[1][0];
        if (!fence) fence = char;
        else if (fence === char) fence = "";
        continue;
      }
      if (fence) continue;

      const plain = fold(line.replace(/[*_`]/g, "")).replace(/^(?:(?:>|#{1,6}|[-+]|\d+[.)])\s+)*/, "");
      const output = plain.match(/^(?:default output|dau ra mac dinh)\s*:\s*(.+)$/);
      if (output) {
        let labeledDuration = null;
        let unlabeledDuration = null;
        for (const part of output[1].split(/[·|]/)) {
          const specification = clean(part).replace(/[.!]$/, "");
          const label = specification.match(DURATION_LABEL);
          if (label) {
            labeledDuration ||= readDuration(specification.slice(label[0].length), true);
          } else if (!TIME_TOKEN.test(specification)) {
            unlabeledDuration ||= readDuration(specification, true);
          }
        }
        const defaultDuration = labeledDuration || unlabeledDuration;
        if (defaultDuration) return defaultDuration;
        continue;
      }
      if (explicitDuration) continue;
      for (const sentence of plain.split(/[.!?;,]\s+/)) {
        const prefix = sentence.match(DURATION_LABEL) || DURATION_REQUESTS.map((request) => sentence.match(request)).find(Boolean);
        const statement = sentence.match(DURATION_OUTPUT_REQUEST) || sentence.match(DURATION_STATEMENT);
        const duration = prefix
          ? readDuration(sentence.slice(prefix[0].length))
          : statement && readDuration(statement[1], true);
        if (duration) {
          explicitDuration = duration;
          break;
        }
      }
    }
    return explicitDuration;
  }

  function formatDurationRequirement({ minSeconds, maxSeconds }) {
    const min = String(minSeconds).replace(".", ",");
    const max = String(maxSeconds).replace(".", ",");
    return minSeconds === maxSeconds ? min : `${min}–${max}`;
  }

  function hasExplicitSceneCount(story) {
    const text = fold(story);
    return /\b(?:exactly|dung|chinh xac|gom|co)\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|mot|hai|ba|bon|nam|sau|bay|tam|chin|muoi)\s+(?:scenes?|shots?|canh)\b/.test(text) ||
      /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:scenes?|shots?)\s+(?:only|total)\b/.test(text);
  }

  function extractPacingRequirement(markdown, story = "") {
    const source = String(markdown || "");
    if (!source.trim()) return null;
    let minShots = null;
    let maxShots = null;
    let maxShotSeconds = null;
    let fence = "";

    for (const line of linesOf(source)) {
      const marker = line.match(/^\s*(`{3,}|~{3,})/);
      if (marker) {
        const char = marker[1][0];
        if (!fence) fence = char;
        else if (fence === char) fence = "";
        continue;
      }
      if (fence) continue;

      const budget = line.match(/\b(?:budget|total|tong)\s+(\d{1,2})\s*[-–—]\s*(\d{1,2})(?:\s*(?:shots?|scenes?|shot cards?|canh))?\b/i) ||
        line.match(/\b(\d{1,2})\s*[-–—]\s*(\d{1,2})\s+(?:shot cards?|shots?|canh)\b/i);
      if (budget && !minShots) {
        const low = Number(budget[1]);
        const high = Number(budget[2]);
        if (low >= 2 && high >= low && high <= 60) {
          minShots = low;
          maxShots = high;
        }
      }

      // Dòng định nhịp độ theo từng beat/shot (VD: "Intro 1.8–2.0s/shot · ... · Ending 2.5–5.0s.")
      if (/s\/(?:shot|canh|cảnh)\b/i.test(line)) {
        const pacingSentence = line.split(/\.\s+(?=[A-Z])/)[0];
        const uppers = [...pacingSentence.matchAll(/\d+(?:[.,]\d+)?\s*[-–—]\s*(\d+(?:[.,]\d+)?)\s*s(?:\b|\/)/gi)]
          .map((m) => Number(m[1].replace(",", ".")))
          .filter((n) => Number.isFinite(n) && n > 0 && n <= 15);
        if (uppers.length) {
          const ceiling = Math.max(...uppers);
          maxShotSeconds = maxShotSeconds ? Math.max(maxShotSeconds, ceiling) : ceiling;
        }
      }

      const explicitMax = fold(line).match(/(?:max(?:imum)?|toi da)\s+(\d+(?:[.,]\d+)?)\s*(?:s|sec|seconds?|giay)\s*(?:\/|per\s+)(?:shot|scene|canh)\b/);
      if (explicitMax) {
        const ceiling = Number(explicitMax[1].replace(",", "."));
        if (Number.isFinite(ceiling) && ceiling > 0 && ceiling <= 15) {
          maxShotSeconds = maxShotSeconds ? Math.min(maxShotSeconds, ceiling) : ceiling;
        }
      }
    }

    if (story && hasExplicitSceneCount(story)) {
      minShots = null;
      maxShots = null;
    }
    if (!minShots && !maxShots && !maxShotSeconds) return null;
    return {
      ...(minShots ? { minShots } : {}),
      ...(maxShots ? { maxShots } : {}),
      ...(maxShotSeconds ? { maxShotSeconds } : {}),
    };
  }

  function validateTimelineDuration(scenes, duration, pacing = null) {
    const start = timeSeconds(scenes[0]?.startTime);
    const end = timeSeconds(scenes.at(-1)?.endTime);
    const actualSeconds = end > start ? end - start : null;
    function invalid(reason) {
      if (!duration) return { ok: false, reason, actualSeconds };
      const expected = formatDurationRequirement(duration);
      const measured = actualSeconds === null
        ? "Chưa đo được thời lượng."
        : `Thời lượng đo được là ${actualSeconds.toLocaleString("vi-VN", { maximumFractionDigits: 9 })} giây.`;
      return { ok: false, reason: `${reason} ${measured} Yêu cầu ${expected} giây.`, actualSeconds };
    }

    let previousEnd = 0;
    const tooLong = [];
    for (const [index, scene] of scenes.entries()) {
      const sceneStart = timeSeconds(scene.startTime);
      const sceneEnd = timeSeconds(scene.endTime);
      const title = clean(scene.title) || `Cảnh ${index + 1}`;
      if (!(sceneEnd > sceneStart)) return invalid(`Mốc thời gian của ${title} chưa hợp lệ.`);
      if (sceneStart !== previousEnd) {
        if (index === 0) return invalid("Cảnh đầu phải bắt đầu tại 00:00.");
        return invalid(sceneStart < previousEnd
          ? `Mốc bắt đầu của ${title} chồng lên cảnh trước.`
          : `Có khoảng trống trước ${title}.`);
      }
      const len = Number((sceneEnd - sceneStart).toFixed(3));
      if (pacing?.maxShotSeconds && len > pacing.maxShotSeconds) {
        tooLong.push(`${title} (${len.toLocaleString("vi-VN")}s)`);
      }
      previousEnd = sceneEnd;
    }
    if (duration && !(actualSeconds >= duration.minSeconds && actualSeconds <= duration.maxSeconds)) {
      return invalid("Mốc kết thúc ngoài thời lượng yêu cầu.");
    }
    if (tooLong.length) {
      const shotBudget = pacing.minShots && pacing.maxShots
        ? ` và chia đủ ${pacing.minShots}–${pacing.maxShots} cảnh`
        : "";
      return invalid(
        `Có cảnh quá dài so với nhịp độ SOP (tối đa ${pacing.maxShotSeconds} giây/cảnh): ${tooLong.join(", ")}. ` +
        `Hãy tách các cảnh dài thành nhiều góc máy ngắn (1,8–${pacing.maxShotSeconds} giây/cảnh)${shotBudget}.`
      );
    }
    if (pacing?.minShots && scenes.length < pacing.minShots) {
      const range = pacing.maxShots ? `${pacing.minShots}–${pacing.maxShots}` : `tối thiểu ${pacing.minShots}`;
      return invalid(
        `Kế hoạch chỉ có ${scenes.length} cảnh, ít hơn yêu cầu ${range} cảnh của SOP. ` +
        `Hãy chia nhỏ các beat thành nhiều góc máy (mỗi cảnh 1,8–${pacing.maxShotSeconds || 5} giây).`
      );
    }
    if (pacing?.maxShots && scenes.length > pacing.maxShots) {
      return invalid(`Kế hoạch có ${scenes.length} cảnh, vượt mức tối đa ${pacing.maxShots} cảnh của SOP.`);
    }
    return { ok: true, reason: "", actualSeconds };
  }

  function validateScene(scene, position, knownIds) {
    const title = clean(scene.title) || `Cảnh ${position + 1}`;
    const { mediaType, startTime = "", endTime = "" } = scene;
    const imagePrompt = clean(scene.imagePrompt);
    const videoPrompt = clean(scene.videoPrompt);
    if (!["image", "video"].includes(mediaType) || !imagePrompt || (mediaType === "video" && !videoPrompt)) {
      throw new Error(`${title} cần prompt ảnh${mediaType === "video" ? " và chuyển động video" : ""}.`);
    }
    if ((startTime || endTime) && !(timeSeconds(endTime) > timeSeconds(startTime))) {
      throw new Error(`Mốc thời gian của ${title} chưa hợp lệ.`);
    }
    if (!Array.isArray(scene.assetIds) || scene.assetIds.some((id) => !knownIds.has(id))) {
      throw new Error(`Ảnh tham chiếu của ${title} không có trong danh sách.`);
    }
    return { title, mediaType, startTime, endTime, imagePrompt, videoPrompt: mediaType === "video" ? videoPrompt : "",
      assetIds: [...new Set(scene.assetIds)] };
  }

  function findSafetyMatches(text) {
    const source = String(text || "");
    if (!source) return [];
    const hits = [];
    const seen = new Set();
    for (const token of BANNED_SAFETY_SUBSTRINGS) {
      const re = new RegExp(`[a-z]*${token}[a-z]*`, "gi");
      for (const match of source.matchAll(re)) {
        const word = match[0].toLowerCase();
        const key = `${token}:${word}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push(word === token ? token : `${word} (${token})`);
      }
    }
    return hits;
  }

  function lintPlan(plan) {
    const safety = [];
    const missingRefs = [...(plan.warnings || [])];
    const unreferencedScenes = [];
    const pacingIssues = [];
    const hasAssets = (plan.assets || []).length > 0;
    const maxShot = plan.pacing?.maxShotSeconds || 6;
    for (const asset of plan.assets || []) {
      if (asset.source !== "generated") continue;
      const hits = findSafetyMatches(asset.prompt);
      if (hits.length) safety.push({ target: `Ref: ${asset.name}`, matches: hits });
    }
    for (const [index, scene] of (plan.scenes || []).entries()) {
      const label = clean(scene.title) || `Cảnh ${index + 1}`;
      const imgHits = findSafetyMatches(scene.imagePrompt);
      if (imgHits.length) safety.push({ target: `${label} (Ảnh)`, matches: imgHits });
      const vidHits = findSafetyMatches(scene.videoPrompt);
      if (vidHits.length) safety.push({ target: `${label} (Video)`, matches: vidHits });
      if (hasAssets && (!scene.assetIds || scene.assetIds.length === 0)) {
        unreferencedScenes.push(label);
      }
      if (scene.startTime && scene.endTime) {
        const len = Number((timeSeconds(scene.endTime) - timeSeconds(scene.startTime)).toFixed(3));
        if (Number.isFinite(len) && len > maxShot) {
          pacingIssues.push(`${label} dài ${len.toLocaleString("vi-VN")}s (vượt ${maxShot}s/cảnh)`);
        }
      }
    }
    return { safety, missingRefs, unreferencedScenes, pacingIssues };
  }

  function makePlan(title, characters, settings, scenes, inventory, style = "", duration = null, warnings = [], pacing = null) {
    if (!scenes.length) throw new Error("Chưa có cảnh nào để tạo.");
    const timeline = validateTimelineDuration(scenes, duration, pacing);
    if ((duration || pacing) && !timeline.ok) {
      const error = new Error(timeline.reason);
      error.code = "INVALID_TIMELINE_DURATION";
      throw error;
    }
    const ids = new Set(inventory.assets.map((asset) => asset.id));
    return { title: clean(title) || "Kịch bản", style, characters, settings, assets: inventory.assets,
      ...(duration ? { duration } : {}),
      ...(pacing ? { pacing } : {}),
      ...(timeline.ok && timeline.actualSeconds !== null ? { durationSeconds: timeline.actualSeconds } : {}),
      ...(warnings.length ? { warnings } : {}),
      scenes: scenes.map((scene, index) => ({
        ...validateScene(scene, index, ids),
        ...(scene.missingReferences?.length ? { missingReferences: scene.missingReferences } : {}),
      })) };
  }

  function definitionContext(value, definitions, inventory) {
    const details = [];
    const assetIds = [];
    for (const name of splitRefs(value)) {
      const definition = definitions.find((entry) => fold(entry.name) === fold(name));
      if (definition) {
        details.push(definition.text ? `${definition.name}: ${definition.text}` : definition.name);
        assetIds.push(...definition.assetIds);
      } else {
        details.push(name);
        const matches = inventory.assets.filter((asset) => asset.source === "local" &&
          fold(stem(asset.name)) === fold(name));
        if (matches.length === 1) assetIds.push(matches[0].id);
      }
    }
    return { text: details.join("; "), assetIds };
  }

  function timeKey(shot) {
    return shot.startTime && shot.endTime ? `${timeSeconds(shot.startTime)}-${timeSeconds(shot.endTime)}` : "";
  }

  function isSop(markdown) {
    return /^\s*#\s+Master SOP v[\d.]+\s*\(Universal\)/i.test(markdown);
  }

  function embeddedStory(markdown) {
    const sections = [...markdown.matchAll(/^\s{0,3}(#{1,6})\s+(.+)$/gm)];
    const entry = sections.findIndex((section) =>
      /^(?:cau chuyen|noi dung cau chuyen|story(?: text)?|kich ban goc)(?:\s*[:—-].*)?$/.test(fold(section[2])));
    const storySections = [];
    for (const [index, section] of sections.entries()) {
      if (!(index === entry || sectionOf(section[2]) || shotHeader("", section[2]))) continue;
      const end = sections[index + 1]?.index;
      const start = index === entry ? section.index + section[0].length : section.index;
      storySections.push(markdown.slice(start, end).trim());
    }
    if (storySections.length) return storySections.join("\n\n").trim();
    const summary = markdown.match(/^2\. One-sentence summary[^:\n]*:\s*(.+)$/mi)?.[1]?.trim();
    return summary && !/^\[\.{3}\]$/.test(summary) ? summary : "";
  }

  function analyzeMarkdown({ markdown = "", story = "", files = [] }) {
    const sop = isSop(markdown);
    const suppliedStory = String(story).trim();
    const originalStory = suppliedStory || (sop ? embeddedStory(markdown) : String(markdown).trim());
    const sections = readSections(sop ? originalStory : `${markdown}\n${story}`);
    const refRows = new Map();
    const shotBlocks = [];
    for (const shot of sections.shots.map((block) => ({ ...block, fields: readShot(block) }))) {
      const key = timeKey(shot);
      const { image, video, motion, body, refs } = shot.fields;
      if (key && !(image || video || motion || body) && refs.length) {
        refRows.set(key, [...(refRows.get(key) || []), ...refs]);
      } else shotBlocks.push(shot);
    }
    if (!shotBlocks.length) {
      const error = new Error(originalStory
        ? "Kịch bản chưa có mục Cảnh hoặc khối prompt theo mốc thời gian."
        : "Tệp SOP là hướng dẫn. Hãy nhập nội dung câu chuyện hoặc thêm các mục Cảnh có prompt.");
      error.code = "NEEDS_STRUCTURED_STORY";
      error.story = originalStory;
      throw error;
    }

    const inventory = makeInventory(files);
    for (const line of sections.references) {
      for (const ref of referencesIn(line)) inventory.resolve(ref, { declare: true });
    }
    const sopStyle = (sop ? markdown : `${markdown}\n${story}`)
      .match(/^\[STYLE\][ \t]*:?[ \t]*["“]([^"”]+)["”]/m)?.[1] || "";
    const style = styleText(sections.style.join(" ") || sopStyle);
    const warnings = [];
    addGeneratedReferences(sections.generatedReferences.map(generatedDefinition), inventory, style, { warnings });
    const characters = readDefinitions(sections.characters, inventory);
    const settings = readDefinitions(sections.settings, inventory);
    const scenes = shotBlocks.map((shot, index) => {
      const fields = shot.fields;
      const mediaType = shot.mediaType || (fields.video || fields.motion ? "video" : "image");
      const title = shot.title || `Cảnh ${index + 1}`;
      const context = [
        definitionContext(fields.characters, characters, inventory),
        definitionContext(fields.settings, settings, inventory),
      ];
      const notes = context.map((part) => part.text).filter(Boolean).join(". ");
      const refs = [...(refRows.get(timeKey(shot)) || []), ...fields.refs];
      const assetIds = [...context.flatMap((part) => part.assetIds),
        ...refs.map((ref) => inventory.resolve(ref, { declare: true }))];
      let imagePrompt = fields.image || fields.body;
      let videoPrompt = fields.video;

      if (mediaType === "video") {
        if (!fields.image && !fields.motion && !fields.video) {
          const split = separateMotion(fields.body);
          imagePrompt = split.image;
          videoPrompt = split.motion ? fields.body : "";
        }
        if (!imagePrompt || !(videoPrompt || fields.motion)) {
          throw new Error(`${title} cần một prompt “Ảnh” cho khung hình đầu và “Chuyển động” hoặc “Video”.`);
        }
        videoPrompt ||= `${imagePrompt.replace(/[.]$/, "")}. ${fields.motion}`;
      }
      return {
        title, mediaType, startTime: shot.startTime, endTime: shot.endTime, assetIds,
        imagePrompt: imagePrompt ? addStyle(clean([imagePrompt, notes].filter(Boolean).join(". ").replace(/\.\./g, ".")), style) : "",
        videoPrompt: videoPrompt ? addStyle(videoPrompt, style) : "",
      };
    });
    const duration = extractDurationRequirement(suppliedStory || (sop ? originalStory : "")) ||
      extractDurationRequirement(markdown);
    return makePlan(sections.title, characters.map((entry) => entry.name), settings.map((entry) => entry.name), scenes, inventory,
      style, duration);
  }

  function validateDraft(draft, files = [], sourceMarkdown = "", {
    generateReferences = false, duration = extractDurationRequirement(sourceMarkdown),
    pacing = null, allowUnresolved = false,
  } = {}) {
    if (!draft || typeof draft.title !== "string" || !clean(draft.title) || !textList(draft.characters) ||
      !textList(draft.settings) || !Array.isArray(draft.scenes) || !draft.scenes.length) {
      throw new Error("Kế hoạch kịch bản chưa đúng định dạng.");
    }
    const style = typeof draft.style === "string" ? styleText(draft.style) : "";
    if (generateReferences && (!style ||
        !Array.isArray(draft.referenceImages))) {
      throw new Error("Kế hoạch cần phong cách và danh sách ảnh tham chiếu tự tạo.");
    }
    const warnings = [];
    const inventory = makeInventory(files);
    for (const line of linesOf(isSop(sourceMarkdown) ? embeddedStory(sourceMarkdown) : sourceMarkdown)) {
      for (const ref of referencesIn(line)) inventory.resolve(ref, { declare: true });
    }
    if (generateReferences) {
      addGeneratedReferences(draft.referenceImages, inventory, style, { allowUnresolved, warnings });
    }
    const scenes = draft.scenes.map((scene, index) => {
      const fields = ["title", "mediaType", "startTime", "endTime", "imagePrompt", "videoPrompt"];
      if (!scene || !fields.every((field) => typeof scene[field] === "string") ||
          !Array.isArray(scene.references) || !scene.references.every((entry) => typeof entry === "string")) {
        throw new Error("Một cảnh trong kế hoạch chưa đúng định dạng.");
      }
      const refNames = expandRefNames(scene.references);
      const assetIds = [];
      const missingReferences = [];
      for (const name of refNames) {
        try {
          assetIds.push(inventory.resolve({ name }, {
            exact: true,
            allowGeneratedFuzzy: generateReferences,
          }));
        } catch (error) {
          if (!allowUnresolved) throw error;
          missingReferences.push(name);
          const sceneLabel = clean(scene.title) || `Cảnh ${index + 1}`;
          warnings.push(`${sceneLabel} tham chiếu ảnh chưa tồn tại: “${name}”.`);
        }
      }
      return {
        ...scene, assetIds, missingReferences,
        imagePrompt: clean(scene.imagePrompt) ? addStyle(clean(scene.imagePrompt), style) : "",
        videoPrompt: clean(scene.videoPrompt) ? addStyle(clean(scene.videoPrompt), style) : "",
      };
    });
    return makePlan(draft.title, draft.characters.map(clean), draft.settings.map(clean), scenes, inventory, style, duration, warnings, pacing);
  }

  function buildQueue(plan) {
    const assets = new Map(plan.assets.map((asset) => [asset.id, asset]));
    const used = new Set(plan.scenes.flatMap((scene) => scene.assetIds));
    const generated = plan.assets.filter((asset) => asset.source === "generated");
    for (const asset of [...generated].reverse()) {
      if (used.has(asset.id)) asset.referenceIds.forEach((id) => used.add(id));
    }
    const referenceJobs = generated.filter((asset) => used.has(asset.id)).map((asset, index) => {
      const label = fold(asset.name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48);
      const filename = `ref-${String(index + 1).padStart(3, "0")}`;
      return {
        sceneId: asset.id, producesReference: asset.id, raw: asset.prompt, prompt: asset.prompt,
        mediaType: "image", timeRange: "", fileTimestamp: label ? `${filename}-${label}` : filename,
        useRef: asset.referenceIds.length > 0, refs: [], referenceIds: asset.referenceIds,
      };
    });
    const sceneJobs = plan.scenes.flatMap((scene, index) => {
      const sceneId = `canh-${String(index + 1).padStart(3, "0")}`;
      const timeRange = scene.startTime ? `${scene.startTime} - ${scene.endTime}` : "";
      const base = timeRange ? timeRange.replaceAll(":", "-").replaceAll(",", ".").replace(" - ", "_") : sceneId;
      const refs = scene.assetIds.map((id) => {
        const asset = assets.get(id);
        if (!asset) throw new Error(`Ảnh tham chiếu ${id} không có trong kế hoạch.`);
        return asset;
      });
      const image = {
        sceneId, raw: scene.imagePrompt, prompt: scene.imagePrompt, mediaType: "image", timeRange,
        fileTimestamp: scene.mediaType === "video" ? `${base}_start` : base,
        useRef: Boolean(refs.length), refs: refs.filter((ref) => ref.source === "library").map((ref) => ref.name),
        referenceIds: scene.assetIds,
      };
      if (scene.mediaType === "image") return [image];
      return [image, {
        sceneId, frameFrom: sceneId, raw: scene.videoPrompt, prompt: scene.videoPrompt, mediaType: "video",
        timeRange, fileTimestamp: base, useRef: false, refs: [], referenceIds: [],
      }];
    });
    return [...referenceJobs, ...sceneJobs];
  }

  function formatMarkdown(plan, originalStory = "") {
    const lines = [`# ${plan.title}`];
    const assets = new Map(plan.assets.map((asset) => [asset.id, asset]));
    const refLines = (ids) => ids.map((id, index) => {
      const asset = assets.get(id);
      if (asset.source === "local") return `Ref: ![Ảnh tham chiếu](<${encodeURIComponent(asset.name)}>)`;
      if (asset.source === "library") return `[ref ${index + 1}: ${asset.name}]`;
      return `Ref: [${asset.name}]`;
    });

    if (plan.duration) lines.push("", `Thời lượng mục tiêu: ${formatDurationRequirement(plan.duration)} giây`);
    if (String(originalStory).trim()) {
      lines.push("", "## Câu chuyện", "", ...linesOf(originalStory).map((line) => `> ${line}`));
    }
    if (plan.style) lines.push("", "## Phong cách", "", plan.style);
    if (plan.characters.length) lines.push("", "## Nhân vật", "", ...plan.characters.map((name) => `- ${name}`));
    if (plan.settings.length) lines.push("", "## Bối cảnh", "", ...plan.settings.map((name) => `- ${name}`));
    const generated = plan.assets.filter((asset) => asset.source === "generated");
    if (generated.length) {
      lines.push("", "## Tạo ảnh tham chiếu");
      for (const asset of generated) {
        lines.push("", `### ${asset.name}`, "", `Loại: ${referenceRoles[asset.role]}`,
          `Ảnh: ${asset.prompt}`, ...refLines(asset.referenceIds));
      }
    }
    for (const [index, scene] of plan.scenes.entries()) {
      const timeRange = scene.startTime ? ` [${scene.startTime} - ${scene.endTime}]` : "";
      const media = scene.mediaType === "video" ? "VIDEO - Image-to-Video" : "IMAGE";
      const title = scene.title.replace(/^(?:cảnh|scene|shot)\s+\d+(?:\s*[—–:-]\s*|$)/i, "");
      lines.push("", `## Cảnh ${index + 1}${title ? ` — ${title}` : ""}${timeRange} [${media}]`, "",
        `Ảnh: ${scene.imagePrompt}`);
      if (scene.videoPrompt) lines.push(`Video: ${scene.videoPrompt}`);
      lines.push(...refLines(scene.assetIds));
    }
    return `${lines.join("\n")}\n`;
  }

  function exportPack(plan, originalStory = "") {
    if (!plan || !Array.isArray(plan.scenes) || !plan.scenes.length) {
      throw new Error("Chưa có bộ prompt hợp lệ để lưu.");
    }
    return {
      format: "h2dev-flow-story-pack",
      version: 1,
      exportedAt: new Date().toISOString(),
      originalStory: String(originalStory || ""),
      plan: {
        title: clean(plan.title) || "Kịch bản",
        style: typeof plan.style === "string" ? plan.style : "",
        characters: Array.isArray(plan.characters) ? plan.characters.map(clean).filter(Boolean) : [],
        settings: Array.isArray(plan.settings) ? plan.settings.map(clean).filter(Boolean) : [],
        ...(plan.duration ? { duration: { ...plan.duration } } : {}),
        ...(plan.pacing ? { pacing: { ...plan.pacing } } : {}),
        ...(Number.isFinite(plan.durationSeconds) ? { durationSeconds: plan.durationSeconds } : {}),
        assets: (plan.assets || []).map((asset) => ({
          id: asset.id,
          name: asset.name,
          source: asset.source,
          ...(asset.role ? { role: asset.role } : {}),
          ...(asset.prompt ? { prompt: asset.prompt } : {}),
          ...(Array.isArray(asset.referenceIds) ? { referenceIds: [...asset.referenceIds] } : {}),
        })),
        scenes: plan.scenes.map((scene) => ({
          title: scene.title,
          mediaType: scene.mediaType,
          startTime: scene.startTime || "",
          endTime: scene.endTime || "",
          imagePrompt: scene.imagePrompt,
          videoPrompt: scene.videoPrompt || "",
          assetIds: [...(scene.assetIds || [])],
          ...(scene.missingReferences?.length ? { missingReferences: [...scene.missingReferences] } : {}),
        })),
      },
    };
  }

  function importPack(raw, files = []) {
    let parsed = raw;
    if (typeof raw === "string") {
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new Error("Tệp bộ prompt JSON không đúng định dạng.");
      }
    }
    if (!parsed || parsed.format !== "h2dev-flow-story-pack" || !parsed.plan ||
        !Array.isArray(parsed.plan.scenes) || !parsed.plan.scenes.length) {
      throw new Error("Tệp không phải bộ prompt hợp lệ của h2dev_flow.");
    }
    const src = parsed.plan;
    const localInventory = makeInventory(files);
    const knownIds = new Set();
    const assets = [];
    const missingLocal = [];

    for (const entry of Array.isArray(src.assets) ? src.assets : []) {
      if (!entry || typeof entry.id !== "string" || !clean(entry.id) ||
          typeof entry.name !== "string" || !clean(entry.name) ||
          !["generated", "library", "local"].includes(entry.source)) {
        throw new Error("Danh sách ảnh tham chiếu trong bộ prompt không hợp lệ.");
      }
      if (knownIds.has(entry.id)) throw new Error(`Trùng mã ảnh tham chiếu “${entry.id}”.`);
      if (entry.source === "generated") {
        if (!clean(entry.prompt) || !Object.hasOwn(referenceRoles, entry.role)) {
          throw new Error(`Ảnh ref “${entry.name}” thiếu loại hoặc prompt.`);
        }
        const refIds = Array.isArray(entry.referenceIds) ? [...new Set(entry.referenceIds)] : [];
        for (const depId of refIds) {
          if (!knownIds.has(depId)) {
            throw new Error(`Ảnh ref “${entry.name}” cần ảnh nguồn “${depId}” được khai báo trước.`);
          }
        }
        assets.push({
          id: entry.id,
          name: clean(entry.name),
          source: "generated",
          role: entry.role,
          prompt: clean(entry.prompt),
          referenceIds: refIds,
        });
      } else if (entry.source === "library") {
        assets.push({ id: entry.id, name: clean(entry.name), source: "library" });
      } else {
        const match = localInventory.assets.find((a) =>
          nameKey(a.name) === nameKey(entry.name) || fold(a.name) === fold(entry.name)
        );
        if (!match) {
          missingLocal.push(entry.name);
        } else {
          assets.push({ id: entry.id, name: match.name, source: "local", file: match.file });
        }
      }
      knownIds.add(entry.id);
    }

    if (missingLocal.length) {
      throw new Error(
        `Bộ prompt cần ảnh trên máy: ${missingLocal.map((n) => `“${n}”`).join(", ")}. ` +
        `Hãy chọn các ảnh này ở mục “Ảnh tham chiếu có sẵn” rồi nạp lại.`
      );
    }

    const scenes = src.scenes.map((scene, index) => ({
      ...validateScene(scene, index, knownIds),
      ...(Array.isArray(scene.missingReferences) && scene.missingReferences.length
        ? { missingReferences: scene.missingReferences.map(clean).filter(Boolean) }
        : {}),
    }));
    const timeline = validateTimelineDuration(scenes, null, null);
    const plan = {
      title: clean(src.title) || "Kịch bản",
      style: typeof src.style === "string" ? clean(src.style) : "",
      characters: Array.isArray(src.characters) ? src.characters.map(clean).filter(Boolean) : [],
      settings: Array.isArray(src.settings) ? src.settings.map(clean).filter(Boolean) : [],
      assets,
      ...(src.duration && Number.isFinite(src.duration.minSeconds) && Number.isFinite(src.duration.maxSeconds)
        ? { duration: { minSeconds: src.duration.minSeconds, maxSeconds: src.duration.maxSeconds } }
        : {}),
      ...(src.pacing && typeof src.pacing === "object" ? { pacing: { ...src.pacing } } : {}),
      ...(timeline.ok && timeline.actualSeconds !== null
        ? { durationSeconds: timeline.actualSeconds }
        : Number.isFinite(src.durationSeconds) ? { durationSeconds: src.durationSeconds } : {}),
      scenes,
    };
    return { plan, originalStory: typeof parsed.originalStory === "string" ? parsed.originalStory : "" };
  }

  return {
    analyzeMarkdown, extractDurationRequirement, extractPacingRequirement,
    validateTimelineDuration, validateDraft, buildQueue, formatMarkdown,
    exportPack, importPack, lintPlan, normalizeRefName,
  };
})();

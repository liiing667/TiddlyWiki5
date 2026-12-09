/*\
title: $:/plugins/tiddlywiki/anthology-package/lib/anthology-core.js
type: application/javascript
module-type: library

Shared helpers for portable anthologies: reference discovery, privacy
boundaries, deterministic link rewriting, package auditing and three-way
merge planning. This module deliberately has no Node-only dependencies so the
same code can run in the command-line exporter, TiddlyWiki and the standalone
offline reader.
\*/

(function(root,factory) {
	"use strict";
	var api = factory();
	if(typeof module !== "undefined" && module.exports) {
		module.exports = api;
	}
	if(typeof window !== "undefined") {
		window.AnthologyCore = api;
	}
})(typeof globalThis !== "undefined" ? globalThis : this,function() {
	"use strict";

	var FORMAT = "tiddlywiki-anthology-package/1";
	var METADATA_TITLE = "$:/plugins/tiddlywiki/anthology-package/PackageMetadata";
	var NOTICE_TITLE = "$:/AnthologyPackage/RestrictedReference";
	var UNRESOLVED_TITLE = "$:/AnthologyPackage/UnresolvedReference";
	var PLACEHOLDER_PATH = "files/anthology-omitted-resource.svg";
	var PACKAGE_TAG = "$:/tags/AnthologyPackage";
	var STATUS = {
		NEW:"new",
		UNCHANGED:"unchanged",
		AUTO:"auto",
		CONFLICT:"conflict",
		ONLINE_ONLY:"online-only"
	};

	var SENSITIVE_FIELD = /(password|passwd|pwd|secret|token|authorization|auth(?:orization)?|cookie|api[_\s-]?key|credential|private[_\s-]?key|access[_\s-]?key|client[_\s-]?secret)/i;
	var SENSITIVE_QUERY = /^(?:password|passwd|pwd|secret|token|access_token|refresh_token|authorization|auth|cookie|api_key|apikey|api-key|key|credential|credentials|client_secret)$/i;
	var CREDENTIAL_PATTERNS = [
		/(?:authorization\s*:\s*bearer\s+)[A-Za-z0-9._~+\/-]{8,}/gi,
		/\b(?:bearer|basic)\s+[A-Za-z0-9._~+\/=-]{12,}/gi,
		/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
		/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
		/\bAKIA[0-9A-Z]{16}\b/g,
		/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
		/\b(?:password|passwd|pwd|secret|token|api[_\s-]?key|access[_\s-]?token|refresh[_\s-]?token|credential(?:s)?)\s*[=:]\s*[^\s&"'>]+/gi
	];
	var EXTERNAL_SCHEME = /^(?:https?|file|ftp|irc|news|obsidian|data|skype|mailto):/i;
	var DOWNLOADABLE_SCHEME = /^(?:https?|file):/i;
	var PACKAGED_PATH = /^(?:\.\.\/|\.\/)?(?:files|assets)\//;

	function escapeHtml(value) {
		return String(value == null ? "" : value).replace(/[&<>"']/g,function(ch) {
			return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch];
		});
	}

	function escapeAttribute(value) {
		return escapeHtml(value).replace(/`/g,"&#96;");
	}

	function escapeRegExp(value) {
		return String(value).replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
	}

	function byteLength(value) {
		if(typeof value !== "string") {
			return 0;
		}
		if(typeof TextEncoder === "function") {
			return new TextEncoder().encode(value).length;
		}
		if(typeof Buffer !== "undefined") {
			return Buffer.byteLength(value,"utf8");
		}
		var count = 0;
		for(var i = 0; i < value.length; i++) {
			var code = value.charCodeAt(i);
			if(code <= 0x7F) {
				count += 1;
			} else if(code <= 0x7FF) {
				count += 2;
			} else if(code >= 0xD800 && code <= 0xDBFF) {
				count += 4;
				i++;
			} else {
				count += 3;
			}
		}
		return count;
	}

	function isExternalReference(target) {
		return typeof target === "string" && EXTERNAL_SCHEME.test(target.trim());
	}

	function isDownloadableReference(target) {
		return typeof target === "string" && DOWNLOADABLE_SCHEME.test(target.trim());
	}

	function isPackagedPath(target) {
		return target === PLACEHOLDER_PATH || PACKAGED_PATH.test(String(target || ""));
	}

	function titleFromReference(target) {
		if(typeof target !== "string") {
			return "";
		}
		return target.trim().split("!!")[0].split("##")[0].trim();
	}

	function parseStringList(value) {
		if(Array.isArray(value)) {
			return value.map(function(item) { return String(item); });
		}
		if(typeof value !== "string") {
			return [];
		}
		var results = [];
		var re = /\[\[([^\[\]]+?)\]\]|([^\s]+)/g;
		var match;
		while((match = re.exec(value)) !== null) {
			results.push(match[1] !== undefined ? match[1] : match[2]);
		}
		return results.filter(Boolean);
	}

	function titleList(titles) {
		return titles.map(function(title) {
			return "[[" + String(title) + "]]";
		}).join(" ");
	}

	function uniquePush(array,value) {
		if(array.indexOf(value) === -1) {
			array.push(value);
		}
	}

	function hashString(value) {
		// A deterministic non-cryptographic revision fingerprint. Asset
		// integrity uses SHA-256 in the exporter; this fingerprint is only used
		// to notice that an online tiddler changed between preview and apply.
		var h1 = 0xdeadbeef ^ value.length,h2 = 0x41c6ce57 ^ value.length;
		for(var i = 0; i < value.length; i++) {
			var ch = value.charCodeAt(i);
			h1 = Math.imul(h1 ^ ch,2654435761);
			h2 = Math.imul(h2 ^ ch,1597334677);
		}
		h1 = Math.imul(h1 ^ (h1 >>> 16),2246822507) ^ Math.imul(h2 ^ (h2 >>> 13),3266489909);
		h2 = Math.imul(h2 ^ (h2 >>> 16),2246822507) ^ Math.imul(h1 ^ (h1 >>> 13),3266489909);
		return (h2 >>> 0).toString(16).padStart(8,"0") + (h1 >>> 0).toString(16).padStart(8,"0");
	}

	function stableValue(value) {
		if(value === undefined) {
			return "\u0000undefined";
		}
		if(value === null) {
			return "\u0000null";
		}
		if(Array.isArray(value)) {
			return "[" + value.map(stableValue).join(",") + "]";
		}
		if(typeof value === "object") {
			var keys = Object.keys(value).sort();
			return "{" + keys.map(function(key) { return JSON.stringify(key) + ":" + stableValue(value[key]); }).join(",") + "}";
		}
		return JSON.stringify(value);
	}

	function fieldsEqual(a,b) {
		return stableValue(a) === stableValue(b);
	}

	function fieldHash(fields) {
		return hashString(stableValue(fields || {}));
	}

	function cloneFields(fields) {
		var output = {};
		Object.keys(fields || {}).forEach(function(name) {
			var value = fields[name];
			output[name] = Array.isArray(value) ? value.slice() : value;
		});
		return output;
	}

	function safeUrl(input,URLConstructor) {
		var raw = String(input || "").trim();
		if(!raw) {
			return {ok:false,url:raw,redacted:false,reason:"empty"};
		}
		if(/^data:/i.test(raw)) {
			return {ok:true,url:raw,redacted:false,protocol:"data:"};
		}
		var U = URLConstructor || (typeof URL === "function" ? URL : null);
		if(!U && typeof require === "function") {
			try { U = require("url").URL; } catch(e) { U = null; }
		}
		if(!U) {
			return {ok:false,url:raw,redacted:false,reason:"no-url-constructor"};
		}
		var parsed;
		try {
			parsed = new U(raw);
		} catch(e) {
			return {ok:false,url:raw,redacted:false,reason:"invalid-url"};
		}
		var redacted = Boolean(parsed.username || parsed.password);
		if(parsed.username || parsed.password) {
			parsed.username = "";
			parsed.password = "";
		}
		var changed = false;
		try {
			Array.from(parsed.searchParams.keys()).forEach(function(key) {
				if(SENSITIVE_QUERY.test(key)) {
					parsed.searchParams.set(key,"[REDACTED]");
					changed = true;
				}
			});
		} catch(e) {
			// Older URL polyfills can omit searchParams.
		}
		return {
			ok:true,
			url:parsed.toString(),
			redacted:redacted || changed,
			protocol:parsed.protocol,
			origin:parsed.origin || null,
			pathname:parsed.pathname || ""
		};
	}

	function redactCredentialString(input) {
		if(typeof input !== "string") {
			return input;
		}
		var output = input;
		output = output.replace(/\b(?:https?|ftp):\/\/[^\s<>{}\[\]`"\\^]+/gi,function(url) {
			var info = safeUrl(url);
			return info.ok && info.redacted ? info.url : url;
		});
		CREDENTIAL_PATTERNS.forEach(function(pattern) {
			output = output.replace(pattern,function(match) {
				if(/PRIVATE KEY/.test(match)) {
					return "-----BEGIN PRIVATE KEY-----[REDACTED]-----END PRIVATE KEY-----";
				}
				if(/^(\s*(?:authorization|password|passwd|pwd|secret|token|api[_\s-]?key|access[_\s-]?token|refresh[_\s-]?token|credential(?:s)?)\s*[=:]\s*)/i.test(match)) {
					return match.slice(0,match.search(/[=:]/) + 1) + " [REDACTED]";
				}
				return "[REDACTED_CREDENTIAL]";
			});
		});
		return output;
	}

	function protectedReason(fields) {
		fields = fields || {};
		var title = String(fields.title || "");
		var tags = parseStringList(fields.tags);
		var normalizedTags = tags.join(" ");
		if(fields["draft.of"] !== undefined && fields["draft.of"] !== "") {
			return "draft";
		}
		if(String(fields.draft || "").toLowerCase() === "yes") {
			return "draft";
		}
		if(Object.keys(fields).some(function(name) { return SENSITIVE_FIELD.test(name); })) {
			return "credential-field";
		}
		if(/(^|[/$])(?:private|privates|secret|secrets|credentials?|auth(?:entication)?|passwords?)(?:[/$]|$)/i.test(title) ||
			/[私秘][密]?/.test(title) || /凭据|凭证|密码|密钥/.test(title)) {
			return "protected-title";
		}
		if(tags.some(function(tag) { return /^(private|secret|confidential|credentials?|draft)$/i.test(tag); })) {
			return "protected-tag";
		}
		if(String(fields.private || "").toLowerCase() === "yes" || String(fields.confidential || "").toLowerCase() === "yes") {
			return "private-flag";
		}
		if(/(tag|^|\s)(private|secret|confidential)(\s|$)/i.test(normalizedTags)) {
			return "private-tag";
		}
		return null;
	}

	function sanitizeFields(fields) {
		var output = {};
		var redactedFields = [];
		Object.keys(fields || {}).forEach(function(name) {
			var value = fields[name];
			if(SENSITIVE_FIELD.test(name)) {
				redactedFields.push(name);
				return;
			}
			if(typeof value === "string") {
				output[name] = redactCredentialString(value);
			} else if(Array.isArray(value)) {
				output[name] = value.map(function(item) {
					return typeof item === "string" ? redactCredentialString(item) : item;
				});
			} else {
				output[name] = value;
			}
		});
		return {fields:output,redactedFields:redactedFields};
	}

	function addReference(list,reference) {
		var key = reference.kind + ":" + reference.target;
		if(!list.some(function(item) { return item.key === key; })) {
			list.push(Object.assign({key:key},reference));
		}
	}

	function extractReferences(text) {
		var refs = [];
		if(typeof text !== "string" || !text) {
			return refs;
		}
		var match;
		var wikiLinkRe = /\[\[([^\[\]\r\n]+?)\]\]/g;
		while((match = wikiLinkRe.exec(text)) !== null) {
			var inner = match[1].trim();
			var pipe = inner.indexOf("|");
			var display = pipe >= 0 ? inner.slice(0,pipe).trim() : inner;
			var target = pipe >= 0 ? inner.slice(pipe + 1).trim() : inner;
			addReference(refs,{kind:isExternalReference(target) ? "url" : "title",target:target,display:display,raw:match[0],index:match.index,rule:"wikilink"});
		}
		var imageRe = /\[img\b(?:[^\[\]]*?)\[\s*(?:([^|\]\r\n]*?)\|)?\s*([^\]\r\n]+?)\s*\]\]/gi;
		while((match = imageRe.exec(text)) !== null) {
			var imageTarget = (match[2] || "").trim();
			addReference(refs,{kind:isExternalReference(imageTarget) ? "url" : "title",target:imageTarget,display:(match[1] || "").trim(),raw:match[0],index:match.index,rule:"image"});
		}
		var extRe = /\[ext\[(?:([^\]|]*?)\|)?\s*([^\]]+?)\s*\]\]/gi;
		while((match = extRe.exec(text)) !== null) {
			var extTarget = (match[2] || "").trim();
			addReference(refs,{kind:"url",target:extTarget,display:(match[1] || "").trim(),raw:match[0],index:match.index,rule:"extlink"});
		}
		var transcludeRe = /\{\{\s*([^{}|][^{}]*?)\s*(?:\|\|[^}]+)?\}\}/g;
		while((match = transcludeRe.exec(text)) !== null) {
			var transTarget = match[1].trim();
			addReference(refs,{kind:isExternalReference(transTarget) ? "url" : "title",target:transTarget,raw:match[0],index:match.index,rule:"transclusion"});
		}
		var widgetAttrRe = /<\$?[A-Za-z][\w-]*(?:\s[^>]*?)?\b(?:to|source|tiddler|src|href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
		while((match = widgetAttrRe.exec(text)) !== null) {
			var attrTarget = (match[1] || match[2] || "").trim();
			if(attrTarget) {
				addReference(refs,{kind:isExternalReference(attrTarget) ? "url" : "title",target:attrTarget,raw:match[0],index:match.index,rule:"widget-attribute"});
			}
		}
		var htmlAttrRe = /\b(?:href|src)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi;
		while((match = htmlAttrRe.exec(text)) !== null) {
			var htmlTarget = (match[1] || match[2] || "").trim();
			if(htmlTarget && !/^#/.test(htmlTarget)) {
				addReference(refs,{kind:isExternalReference(htmlTarget) ? "url" : "relative",target:htmlTarget,raw:match[0],index:match.index,rule:"html-attribute"});
			}
		}
		var bareUrlRe = /\b(?:https?|file|ftp|irc|news|obsidian|data|skype|mailto):[^\s<>{}\[\]`"\\^]+/gi;
		while((match = bareUrlRe.exec(text)) !== null) {
			var bareTarget = match[0].replace(/[.,;:!?)]+$/,"");
			addReference(refs,{kind:"url",target:bareTarget,raw:match[0],index:match.index,rule:"bare-url"});
		}
		return refs;
	}

	function extractReferencesFromFields(fields) {
		fields = fields || {};
		var refs = extractReferences(String(fields.text || ""));
		["_canonical_uri","canonical_uri","url","src","href","image"].forEach(function(name) {
			var value = fields[name];
			if(typeof value === "string" && value.trim()) {
				addReference(refs,{kind:isExternalReference(value) ? "url" : "title",target:value.trim(),raw:name + "=" + value,rule:"field:" + name});
			}
		});
		return refs;
	}

	function rewriteTarget(target,name,options,record) {
		var raw = String(target || "").trim();
		if(!raw) {
			return raw;
		}
		if(isPackagedPath(raw) || /^data:/i.test(raw) || /^[#?]/.test(raw)) {
			return raw;
		}
		if(isExternalReference(raw)) {
			var local = lookupUrl(options.urlMap,raw);
			if(local) {
				if(record) {
					record.packaged = local;
					record.original = raw;
				}
				return local;
			}
			var replacement = name === "source" || name === "src" ? options.placeholderPath : options.noticeTitle;
			if(record) {
				record.packaged = replacement;
				record.original = raw;
			}
			return replacement;
		}
		var baseTitle = titleFromReference(raw);
		if(options.includedTitles.has(baseTitle)) {
			return raw;
		}
		if(options.blockedTitles.has(baseTitle)) {
			var blockedReplacement = name === "source" || name === "src" ? options.placeholderPath : options.noticeTitle;
			if(record) {
				record.packaged = blockedReplacement;
				record.original = raw;
			}
			return blockedReplacement;
		}
		var unresolvedReplacement = name === "source" || name === "src" ? options.placeholderPath : options.unresolvedTitle;
		if(record) {
			record.packaged = unresolvedReplacement;
			record.original = raw;
		}
		return unresolvedReplacement;
	}

	function lookupUrl(urlMap,target) {
		if(urlMap.has(target)) {
			return urlMap.get(target);
		}
		var info = safeUrl(target);
		if(info.ok && urlMap.has(info.url)) {
			return urlMap.get(info.url);
		}
		return null;
	}

	function createRewriteOptions(options) {
		options = options || {};
		return {
			includedTitles:options.includedTitles || new Set(),
			blockedTitles:options.blockedTitles || new Set(),
			urlMap:options.urlMap || new Map(),
			noticeTitle:options.noticeTitle || NOTICE_TITLE,
			unresolvedTitle:options.unresolvedTitle || UNRESOLVED_TITLE,
			placeholderPath:options.placeholderPath || PLACEHOLDER_PATH,
			records:options.records || []
		};
	}

	function rewriteReferencesInText(text,options) {
		options = createRewriteOptions(options);
		if(typeof text !== "string" || !text) {
			return text;
		}
		var output = text;
		options.records = options.records || [];

		output = output.replace(/\[\[([^\[\]\r\n]+?)\]\]/g,function(match,inner) {
			var trimmed = inner.trim();
			var pipe = trimmed.indexOf("|");
			var display = pipe >= 0 ? trimmed.slice(0,pipe).trim() : trimmed;
			var target = pipe >= 0 ? trimmed.slice(pipe + 1).trim() : trimmed;
			var record = {};
			var rewritten = rewriteTarget(target,"to",options,record);
			if(record.packaged && record.original && record.packaged !== record.original) {
				options.records.push(record);
			}
			if(isPackagedPath(rewritten)) {
				return '<a href="' + escapeAttribute(rewritten) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(display || rewritten.split("/").pop()) + "</a>";
			}
			return pipe >= 0 ? "[[" + display + "|" + rewritten + "]]" : "[[" + rewritten + "]]";
		});

		output = output.replace(/(\[img\b(?:[^\[\]]*?)\[\s*)(?:([^|\]\r\n]*?)\|)?\s*([^\]\r\n]+?)(\s*\]\])/gi,function(match,prefix,tooltip,source,suffix) {
			var record = {};
			var rewritten = rewriteTarget(source,"source",options,record);
			if(record.packaged && record.original && record.packaged !== record.original) {
				options.records.push(record);
			}
			return prefix + (tooltip ? tooltip + "|" : "") + rewritten + suffix;
		});

		output = output.replace(/(\[ext\[(?:([^\]|]*?)\|)?\s*)([^\]]+?)(\s*\]\])/gi,function(match,prefix,tooltip,target,suffix) {
			var record = {};
			var rewritten = rewriteTarget(target,"href",options,record);
			if(record.packaged && record.original && record.packaged !== record.original) {
				options.records.push(record);
			}
			return prefix + rewritten + suffix;
		});

		output = output.replace(/\{\{\s*([^{}|][^{}]*?)\s*(?:\|\|[^}]+)?\}\}/g,function(match,target) {
			var record = {};
			var rewritten = rewriteTarget(target.trim(),"tiddler",options,record);
			if(record.packaged && record.original && record.packaged !== record.original) {
				options.records.push(record);
			}
			return "{{" + rewritten + "}}";
		});

		output = output.replace(/(<\$?[A-Za-z][\w-]*(?:\s[^>]*?)?\b(?:to|source|tiddler|src|href)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,function(match,prefix,doubleValue,singleValue) {
			var value = doubleValue !== undefined ? doubleValue : singleValue;
			var quote = doubleValue !== undefined ? '"' : "'";
			var attr = prefix.match(/(?:to|source|tiddler|src|href)\s*=\s*$/i);
			var name = attr ? attr[0].replace(/\s*=\s*$/,"").toLowerCase() : "to";
			var record = {};
			var rewritten = rewriteTarget(value,name,options,record);
			if(record.packaged && record.original && record.packaged !== record.original) {
				options.records.push(record);
			}
			return prefix + quote + rewritten + quote;
		});

		output = output.replace(/\b((?:href|src)\s*=\s*)(?:"([^"]+)"|'([^']+)')/gi,function(match,prefix,doubleValue,singleValue) {
			var value = doubleValue !== undefined ? doubleValue : singleValue;
			var quote = doubleValue !== undefined ? '"' : "'";
			var name = /src/i.test(prefix) ? "src" : "href";
			var record = {};
			var rewritten = rewriteTarget(value,name,options,record);
			if(record.packaged && record.original && record.packaged !== record.original) {
				options.records.push(record);
			}
			return prefix + quote + rewritten + quote;
		});

		output = output.replace(/\b(?:https?|file|ftp|irc|news|obsidian|data|skype|mailto):[^\s<>{}\[\]`"\\^]+/gi,function(url) {
			var trailing = url.match(/[.,;:!?)]+$/);
			var trimmed = trailing ? url.slice(0,traling.length) : url;
			var record = {};
			var rewritten = rewriteTarget(trimmed,"href",options,record);
			if(record.packaged && record.original && record.packaged !== record.original) {
				options.records.push(record);
			}
			return rewritten + (trailing ? trailing[0] : "");
		});

		options.records = options.records.filter(function(record) {
			return record && record.original && record.packaged && record.original !== record.packaged;
		});
		return output;
	}

	function applyRewriteRecords(text,records) {
		if(typeof text !== "string" || !Array.isArray(records)) {
			return text;
		}
		var output = text;
		records.forEach(function(record) {
			if(record && typeof record.packaged === "string" && typeof record.original === "string" && record.packaged !== record.original) {
				output = output.split(record.packaged).join(record.original);
			}
		});
		return output;
	}

	function noticeTiddler(title) {
		if(title === UNRESOLVED_TITLE) {
			return {
				title:UNRESOLVED_TITLE,
				type:"text/vnd.tiddlywiki",
				tags:PACKAGE_TAG,
				text:"! 未收录引用\n\n该引用指向的对象不在本次选集的实际引用闭包中，或在源知识库中不存在。为保证成品自包含，阅读器会把该链接显示为本说明页；成品内没有指向原服务器或未收录对象的可执行链接。"
			};
		}
		return {
			title:NOTICE_TITLE,
			type:"text/vnd.tiddlywiki",
			tags:PACKAGE_TAG,
			text:"! 受限引用已停止\n\n该引用属于私密笔记、未选草稿或远端凭据等不应随选集带走的对象。导出器在实际引用边界处停止遍历；本页是包内安全替代目标，不包含被排除对象的正文或凭据。"
		};
	}

	function verifyPackageData(data) {
		data = data || {};
		var tiddlers = Array.isArray(data.tiddlers) ? data.tiddlers : [];
		var assets = Array.isArray(data.assets) ? data.assets : [];
		var titles = new Set(tiddlers.map(function(t) { return t && t.title; }).filter(Boolean));
		var paths = new Set(assets.map(function(a) { return a && a.path; }).filter(Boolean));
		var checks = [];
		var issues = [];
		function check(name,ok,details) {
			checks.push({name:name,ok:Boolean(ok),details:details || ""});
			if(!ok) {
				issues.push({check:name,details:details || ""});
			}
		}
		check("package-format",data.format === FORMAT,"expected " + FORMAT);
		check("selected-tiddlers-present",Array.isArray(data.selectedTitles) && data.selectedTitles.length > 0 && data.selectedTitles.every(function(title) { return titles.has(title); }),"");
		check("tiddler-count",tiddlers.length > 0,tiddlers.length + " tiddlers");
		check("asset-count",assets.length > 0,assets.length + " assets");
		var payload = JSON.stringify(tiddlers);
		var badLinks = [];
		tiddlers.forEach(function(tiddler) {
			if(!tiddler || tiddler.title === METADATA_TITLE) {
				return;
			}
			extractReferencesFromFields(tiddler).forEach(function(ref) {
				var target = ref.target;
				if(isExternalReference(target) && !/^data:/i.test(target)) {
					badLinks.push(tiddler.title + " -> external " + target);
				} else if(ref.kind === "relative" || isPackagedPath(target) || (ref.rule && ref.rule.indexOf("field:_canonical_uri") === 0)) {
					var assetPath = String(target).split("#")[0].split("?")[0].replace(/^\.\//,"");
					if(!paths.has(assetPath)) {
						badLinks.push(tiddler.title + " -> missing asset " + assetPath);
					}
				} else if(ref.kind === "title") {
					var base = titleFromReference(target);
					if(base !== NOTICE_TITLE && base !== UNRESOLVED_TITLE && !titles.has(base)) {
						badLinks.push(tiddler.title + " -> missing tiddler " + base);
					}
				}
			});
		});
		check("links-point-to-included-objects",badLinks.length === 0,badLinks.slice(0,20).join("; "));
		var incomplete = assets.filter(function(asset) {
			return !asset || asset.status !== "complete" || !asset.path || !asset.sha256 || !asset.bytes;
		});
		check("assets-complete",incomplete.length === 0,incomplete.map(function(a) { return a && (a.id || a.path); }).join(", "));
		var secretHits = [];
		tiddlers.forEach(function(tiddler) {
			if(!tiddler || tiddler.title === METADATA_TITLE) {
				return;
			}
			Object.keys(tiddler).forEach(function(name) {
				if(SENSITIVE_FIELD.test(name)) {
					secretHits.push(tiddler.title + ":" + name);
				}
			});
			var raw = String(tiddler.text || "");
			if(/(?:ghp_|github_pat_|AKIA[0-9A-Z]{16}|BEGIN [A-Z ]*PRIVATE KEY|Bearer\s+[A-Za-z0-9])/i.test(raw)) {
				secretHits.push(tiddler.title + ":text");
			}
		});
		check("no-credentials",secretHits.length === 0,secretHits.join(", "));
		var excludedLeak = [];
		(data.excludedTitles || []).forEach(function(title) {
			if(titles.has(title) || payload.indexOf(title) >= 0) {
				excludedLeak.push(title);
			}
		});
		check("excluded-objects-absent",excludedLeak.length === 0,excludedLeak.join(", "));
		return {
			ok:issues.length === 0,
			checks:checks,
			issues:issues,
			summary:{
				tiddlerCount:tiddlers.length,
				assetCount:assets.length,
				checkCount:checks.length,
				passedCount:checks.filter(function(c) { return c.ok; }).length
			}
		};
	}

	function getText(fields) {
		return fields && typeof fields.text === "string" ? fields.text : "";
	}

	function callDmp(dmp,name) {
		var args = Array.prototype.slice.call(arguments,2);
		var camel = name.replace(/_([a-z])/g,function(match,letter) {
			return letter.toUpperCase();
		});
		var fn = dmp && (typeof dmp[name] === "function" ? dmp[name] : dmp[camel]);
		if(typeof fn !== "function") {
			return null;
		}
		return fn.apply(dmp,args);
	}

	function changedIntervals(base,variant,dmp) {
		var diffs = callDmp(dmp,"diff_main",base,variant,false);
		if(!diffs) {
			return [{start:0,end:base.length}];
		}
		callDmp(dmp,"diff_cleanupSemantic",diffs);
		var intervals = [];
		var offset = 0;
		diffs.forEach(function(diff) {
			var type = diff[0],text = diff[1];
			if(type === 0) {
				offset += text.length;
			} else if(type === -1) {
				intervals.push({start:offset,end:offset + text.length});
				offset += text.length;
			} else if(type === 1) {
				intervals.push({start:offset,end:offset});
			}
		});
		return intervals.filter(function(interval) {
			return interval.start !== interval.end || interval.start === interval.end;
		}).sort(function(a,b) { return a.start - b.start; });
	}

	function intervalsOverlap(a,b) {
		if(a.start === a.end || b.start === b.end) {
			if(a.start === b.start && a.end === b.end) {
				return true;
			}
			var point = a.start === a.end ? a.start : null;
			if(point !== null) {
				// An insertion touching the boundary of another edit is adjacent,
				// not conflicting. Insertions strictly inside do conflict.
				return b.start !== b.end && point > b.start && point < b.end;
			}
			point = b.start === b.end ? b.start : null;
			if(point !== null) {
				return a.start !== a.end && point > a.start && point < a.end;
			}
			return false;
		}
		return a.start < b.end && b.start < a.end;
	}

	function mergeText(base,incoming,online,dmp) {
		if(incoming === online) {
			return {ok:true,text:incoming};
		}
		if(incoming === base) {
			return {ok:true,text:online};
		}
		if(online === base) {
			return {ok:true,text:incoming};
		}
		if(!dmp || !callDmp(dmp,"diff_main",base,incoming,false)) {
			return {ok:false};
		}
		var offlineIntervals = changedIntervals(base,incoming,dmp);
		var onlineIntervals = changedIntervals(base,online,dmp);
		for(var i = 0; i < offlineIntervals.length; i++) {
			for(var j = 0; j < onlineIntervals.length; j++) {
				if(intervalsOverlap(offlineIntervals[i],onlineIntervals[j])) {
					return {ok:false};
				}
			}
		}
		var patches = callDmp(dmp,"patch_make",base,incoming);
		var applied = callDmp(dmp,"patch_apply",patches,online);
		if(!applied) {
			return {ok:false};
		}
		if(applied[1].some(function(success) { return !success; })) {
			return {ok:false};
		}
		return {ok:true,text:applied[0]};
	}

	function threeWayMergeFields(base,incoming,online,options) {
		options = options || {};
		base = base || {};
		incoming = incoming || {};
		online = online || {};
		var merged = cloneFields(online);
		var conflicts = [];
		var autoFields = [];
		var deletedFields = [];
		var keys = {};
		[base,incoming,online].forEach(function(fields) {
			Object.keys(fields || {}).forEach(function(key) { keys[key] = true; });
		});
		Object.keys(keys).sort().forEach(function(field) {
			var b = base[field],i = incoming[field],o = online[field];
			var bHas = Object.prototype.hasOwnProperty.call(base,field),
				iHas = Object.prototype.hasOwnProperty.call(incoming,field),
				oHas = Object.prototype.hasOwnProperty.call(online,field);
			if(iHas === bHas && fieldsEqual(i,b)) {
				return;
			}
			if(iHas === oHas && fieldsEqual(i,o)) {
				return;
			}
			var offlineChanged = !fieldsEqual(i,b) || iHas !== bHas;
			var onlineChanged = !fieldsEqual(o,b) || oHas !== bHas;
			if(!offlineChanged) {
				return;
			}
			if(!onlineChanged) {
				if(iHas) {
					merged[field] = i;
					autoFields.push(field);
				} else {
					delete merged[field];
					deletedFields.push(field);
					autoFields.push(field);
				}
				return;
			}
			if(field === "text" && typeof b === "string" && typeof i === "string" && typeof o === "string") {
				var textMerge = mergeText(b,i,o,options.dmp);
				if(textMerge.ok) {
					merged[field] = textMerge.text;
					autoFields.push(field);
					return;
				}
			}
			conflicts.push({
				field:field,
				base:bHas ? b : undefined,
				incoming:iHas ? i : undefined,
				online:oHas ? o : undefined
			});
		});
		return {
			fields:merged,
			base:base,
			incoming:incoming,
			online:online,
			conflicts:conflicts,
			autoFields:autoFields,
			deletedFields:deletedFields,
			status:conflicts.length ? STATUS.CONFLICT : (autoFields.length ? STATUS.AUTO : STATUS.UNCHANGED)
		};
	}

	function mergeOfflineFields(base,incoming,online) {
		base = base || {};
		incoming = incoming || {};
		online = online || {};
		var merged = cloneFields(online);
		var keys = {};
		[base,incoming,online].forEach(function(fields) {
			Object.keys(fields || {}).forEach(function(key) { keys[key] = true; });
		});
		Object.keys(keys).forEach(function(field) {
			var bHas = Object.prototype.hasOwnProperty.call(base,field),
				iHas = Object.prototype.hasOwnProperty.call(incoming,field);
			if(fieldsEqual(incoming[field],base[field]) && iHas === bHas) {
				return;
			}
			if(iHas) {
				merged[field] = incoming[field];
			} else {
				delete merged[field];
			}
		});
		return merged;
	}

	function reverseRewrites(fields,records) {
		var output = cloneFields(fields);
		if(typeof output.text === "string" && Array.isArray(records)) {
			output.text = applyRewriteRecords(output.text,records);
		}
		return output;
	}

	function computeTitlesRevision(wiki,titles) {
		var sorted = Array.from(new Set(titles)).sort();
		return hashString(sorted.map(function(title) {
			var tiddler = wiki.getTiddler(title);
			return title + "\u0001" + (tiddler ? fieldHash(tiddler.fields) : "\u0002missing");
		}).join("\u0000"));
	}

	function prepareImportContext(context) {
		var wiki = context.wiki;
		var importData = context.importData || {};
		var newFields = context.newFields || {};
		var incomingTiddlers = context.incomingTiddlers || [];
		var tiddlers = context.tiddlers || [];
		var metadataTiddler = importData.tiddlers && importData.tiddlers[METADATA_TITLE];
		if(!metadataTiddler || typeof metadataTiddler.text !== "string") {
			return context;
		}
		var metadata;
		try {
			metadata = JSON.parse(metadataTiddler.text);
		} catch(e) {
			return context;
		}
		if(!metadata || metadata.format !== FORMAT || !metadata.base) {
			return context;
		}
		context.anthologyMetadata = metadata;
		var originalTiddlers = tiddlers.slice();
		// The metadata tiddler is a control record, not wiki content.
		delete importData.tiddlers[METADATA_TITLE];
		var filteredIncoming = incomingTiddlers.filter(function(title) { return title !== METADATA_TITLE; });
		var filteredTiddlers = tiddlers.filter(function(tiddler) { return tiddler && tiddler.title !== METADATA_TITLE; });
		context.incomingTiddlers.splice(0,context.incomingTiddlers.length);
		Array.prototype.push.apply(context.incomingTiddlers,filteredIncoming);
		context.tiddlers = filteredTiddlers;
		var conflictTitles = [];
		var autoTitles = [];
		var unchangedTitles = [];
		var onlineOnlyTitles = [];
		var titles = filteredTiddlers.map(function(tiddler) { return tiddler.title; }).filter(Boolean);
		titles.forEach(function(title) {
			var payload = importData.tiddlers[title];
			if(!payload) {
				return;
			}
			if(payload["offline-anthology-synthetic"] === "yes") {
				newFields["selection-" + title] = "unchecked";
				newFields["offline-status-" + title] = "synthetic";
				delete importData.tiddlers[title];
				return;
			}
			var baseEntry = metadata.base[title];
			var records = metadata.rewrites && metadata.rewrites[title] || [];
			var incoming = reverseRewrites(payload,records);
			var onlineTiddler = wiki.getTiddler(title);
			var online = onlineTiddler ? cloneFields(onlineTiddler.fields) : {};
			if(!baseEntry || !onlineTiddler) {
				newFields["offline-status-" + title] = STATUS.NEW;
				newFields["offline-review-title-" + title] = fieldHash(online);
				importData.tiddlers[title] = incoming;
				newFields["selection-" + title] = "checked";
				onlineOnlyTitles.push(title);
				return;
			}
			var base = baseEntry.fields || {};
			var plan = threeWayMergeFields(base,incoming,online,{
				dmp:context.dmp || (typeof $tw !== "undefined" && $tw && $tw.modules ? null : null)
			});
			var status = plan.status;
			if(status === STATUS.UNCHANGED) {
				newFields["selection-" + title] = "unchecked";
				unchangedTitles.push(title);
			} else if(status === STATUS.CONFLICT) {
				newFields["selection-" + title] = "checked";
				conflictTitles.push(title);
			} else {
				newFields["selection-" + title] = "checked";
				autoTitles.push(title);
			}
			newFields["offline-status-" + title] = status;
			newFields["offline-review-title-" + title] = fieldHash(online);
			newFields["offline-base-text-" + title] = getText(base);
			newFields["offline-online-text-" + title] = getText(online);
			newFields["offline-incoming-text-" + title] = getText(incoming);
			newFields["offline-conflict-fields-" + title] = plan.conflicts.map(function(conflict) { return conflict.field; }).join(" ");
			newFields["offline-merged-fields-" + title] = JSON.stringify(plan.fields);
			newFields["offline-online-fields-" + title] = JSON.stringify(online);
			newFields["offline-incoming-fields-" + title] = JSON.stringify(incoming);
			newFields["offline-base-fields-" + title] = JSON.stringify(base);
			newFields["offline-choice-" + title] = "online";
			if(status === STATUS.CONFLICT) {
				newFields["offline-merged-online-fields-" + title] = JSON.stringify(plan.fields);
				newFields["offline-merged-offline-fields-" + title] = JSON.stringify(mergeOfflineFields(base,incoming,online));
			}
			// The import listing applies the preview result. For a conflict the
			// default is the online version, so merely confirming the preview is
			// non-destructive. Choosing the offline version swaps this payload in
			// the before-import hook.
			importData.tiddlers[title] = plan.fields;
		});
		newFields["offline-merge-version"] = "1";
		newFields["offline-package-id"] = String(metadata.packageId || "");
		newFields["offline-conflict-titles"] = titleList(conflictTitles);
		newFields["offline-auto-titles"] = titleList(autoTitles);
		newFields["offline-unchanged-titles"] = titleList(unchangedTitles);
		newFields["offline-online-only-titles"] = titleList(onlineOnlyTitles);
		newFields["offline-review-titles"] = titleList(titles);
		newFields["offline-auto-count"] = String(autoTitles.length);
		newFields["offline-conflict-count"] = String(conflictTitles.length);
		newFields["offline-unchanged-count"] = String(unchangedTitles.length);
		newFields["offline-new-count"] = String(onlineOnlyTitles.length);
		newFields["offline-review-token"] = computeTitlesRevision(wiki,titles);
		newFields["offline-original-payload"] = JSON.stringify(originalTiddlers);
		context.newFields = newFields;
		return context;
	}

	function performImportContext(context) {
		var wiki = context.wiki;
		var importTiddler = context.importTiddler;
		var importData = context.importData;
		if(!importTiddler || !importTiddler.fields || !importTiddler.fields["offline-merge-version"]) {
			return context;
		}
		var fields = importTiddler.fields;
		var titles = parseStringList(fields["offline-review-titles"]);
		var previewToken = String(fields["offline-review-token"] || "");
		var currentToken = computeTitlesRevision(wiki,titles);
		if(previewToken !== currentToken) {
			context.cancelled = true;
			context.stale = true;
			context.stalePreviewToken = previewToken;
			context.staleCurrentToken = currentToken;
			wiki.addTiddler(new TiddlerCtor(wiki,importTiddler,{
				status:"stale",
				"offline-stale":"yes",
				"offline-stale-preview-token":previewToken,
				"offline-stale-current-token":currentToken,
				text:"! 选集回迁预览已过期\n\n预览之后在线稿发生了变化。为避免按旧选择覆盖线上内容，本次未写入任何选集资料。请点击“重新审阅”生成新的预览，再确认回迁。"
			}));
			return context;
		}
		var conflicts = parseStringList(fields["offline-conflict-titles"]);
		conflicts.forEach(function(title) {
			var choice = String(fields["offline-choice-" + title] || "online");
			var chosen = fields["offline-merged-" + (choice === "offline" ? "offline" : "online") + "-fields-" + title];
			if(chosen) {
				try {
					importData.tiddlers[title] = JSON.parse(chosen);
				} catch(e) {
					importData.tiddlers[title] = JSON.parse(fields["offline-online-fields-" + title]);
				}
			}
		});
		context.importData = importData;
		context.importReport = context.importReport || [];
		context.importReport.push("# 选集回迁：自动合并 " + parseStringList(fields["offline-auto-titles"]).length +
			" 篇，冲突 " + conflicts.length + " 篇，未变 " + parseStringList(fields["offline-unchanged-titles"]).length + " 篇");
		return context;
	}

	function TiddlerCtor(wiki,base,fields) {
		if(typeof $tw !== "undefined" && $tw && $tw.Tiddler) {
			return new $tw.Tiddler(base,fields);
		}
		return Object.assign({},base && base.fields ? base.fields : base,fields);
	}

	function buildMetadata(data) {
		return {
			title:METADATA_TITLE,
			type:"application/json",
			"offline-anthology-format":FORMAT,
			text:JSON.stringify(data,null,2)
		};
	}

	return {
		FORMAT:FORMAT,
		METADATA_TITLE:METADATA_TITLE,
		NOTICE_TITLE:NOTICE_TITLE,
		UNRESOLVED_TITLE:UNRESOLVED_TITLE,
		PLACEHOLDER_PATH:PLACEHOLDER_PATH,
		PACKAGE_TAG:PACKAGE_TAG,
		STATUS:STATUS,
		isExternalReference:isExternalReference,
		isDownloadableReference:isDownloadableReference,
		isPackagedPath:isPackagedPath,
		titleFromReference:titleFromReference,
		parseStringList:parseStringList,
		titleList:titleList,
		byteLength:byteLength,
		hashString:hashString,
		fieldHash:fieldHash,
		fieldsEqual:fieldsEqual,
		cloneFields:cloneFields,
		safeUrl:safeUrl,
		redactCredentialString:redactCredentialString,
		protectedReason:protectedReason,
		sanitizeFields:sanitizeFields,
		extractReferences:extractReferences,
		extractReferencesFromFields:extractReferencesFromFields,
		rewriteReferencesInText:rewriteReferencesInText,
		applyRewriteRecords:applyRewriteRecords,
		noticeTiddler:noticeTiddler,
		verifyPackageData:verifyPackageData,
		threeWayMergeFields:threeWayMergeFields,
		computeTitlesRevision:computeTitlesRevision,
		prepareImportContext:prepareImportContext,
		performImportContext:performImportContext,
		buildMetadata:buildMetadata,
		escapeHtml:escapeHtml,
		escapeAttribute:escapeAttribute,
		escapeRegExp:escapeRegExp
	};
});

/*\
title: $:/plugins/tiddlywiki/offline-reading-package/lib/reading-package-core.js
type: application/javascript
module-type: library

Shared, dependency-free graph, sanitization, rewriting and verification helpers
for the offline reading package exporter and its browser reader.
\*/

(function(root,factory) {
	"use strict";
	var api = factory();
	if(typeof module !== "undefined" && module.exports) {
		module.exports = api;
	}
	if(typeof window !== "undefined") {
		window.ReadingPackageCore = api;
	}
	if(typeof $tw !== "undefined" && $tw && $tw.modules) {
		// When executed as a TiddlyWiki string module, the module runner also
		// copies sandbox.module.exports back to moduleInfo.exports.
	}
})(typeof globalThis !== "undefined" ? globalThis : this,function() {
	"use strict";

	var PACKAGE_FORMAT = "tiddlywiki-offline-reading-package/1";
	var NOTICE_TITLE = "$:/offline-reading-package/ReferenceNotice";
	var UNRESOLVED_TITLE = "$:/offline-reading-package/UnresolvedReference";
	var PLACEHOLDER_PATH = "files/offline-omitted-resource.svg";

	var SENSITIVE_FIELD_PATTERN = /(password|passwd|pwd|secret|token|authorization|auth(?:orization)?|cookie|api[_\s-]?key|apikey|credential|private[_\s-]?key|access[_\s-]?key|client[_\s-]?secret)/i;
	var SENSITIVE_QUERY_PATTERN = /^(?:password|passwd|pwd|secret|token|access_token|refresh_token|authorization|auth|cookie|api_key|apikey|api-key|key|credential|credentials|client_secret)$/i;
	var CREDENTIAL_VALUE_PATTERNS = [
		/(?:authorization\s*:\s*bearer\s+)[A-Za-z0-9._~+\/-]{8,}/gi,
		/\b(?:bearer|basic)\s+[A-Za-z0-9._~+\/=-]{12,}/gi,
		/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
		/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
		/\bAKIA[0-9A-Z]{16}\b/g,
		/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
		/\b(?:password|passwd|pwd|secret|token|api[_\s-]?key|access[_\s-]?token|refresh[_\s-]?token|credential(?:s)?)\s*[=:]\s*[^\s&"'>]+/gi
	];

	var EXTERNAL_SCHEME_PATTERN = /^(?:https?|file|ftp|irc|news|obsidian|data|skype|mailto):/i;
	var DOWNLOADABLE_SCHEME_PATTERN = /^(?:https?|file):/i;
	var URLConstructor = (typeof URL === "function" ? URL : null);
	if(!URLConstructor && typeof require === "function") {
		try { URLConstructor = require("url").URL; } catch(e) { URLConstructor = null; }
	}

	function escapeHtml(value) {
		return String(value == null ? "" : value).replace(/[&<>"']/g,function(ch) {
			return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch];
		});
	}

	function isPackagedAssetPath(target) {
		return target === PLACEHOLDER_PATH || /^(?:\.\.\/|\.\/)?(?:files|assets)\//.test(String(target || ""));
	}

	function isExternalReference(target) {
		return typeof target === "string" && EXTERNAL_SCHEME_PATTERN.test(target.trim());
	}

	function isDownloadableReference(target) {
		return typeof target === "string" && DOWNLOADABLE_SCHEME_PATTERN.test(target.trim());
	}

	function titleFromReference(target) {
		if(typeof target !== "string") {
			return "";
		}
		var value = target.trim();
		// Text references can be Title!!field or Title##index.
		value = value.split("!!")[0].split("##")[0].trim();
		return value;
	}

	function parseStringList(value) {
		if(Array.isArray(value)) {
			return value.map(function(item) { return String(item); });
		}
		if(typeof value !== "string") {
			return [];
		}
		return value.split(/\s+/).filter(Boolean);
	}

	function safeUrl(input) {
		var raw = String(input || "").trim();
		if(!raw) {
			return {ok:false, url:raw, redacted:false, reason:"empty"};
		}
		if(raw.indexOf("data:") === 0) {
			return {ok:true, url:raw, redacted:false, protocol:"data:"};
		}
		var parsed;
		try {
			parsed = new URLConstructor(raw);
		} catch(e) {
			return {ok:false, url:raw, redacted:false, reason:"invalid-url"};
		}
		var redacted = Boolean(parsed.username || parsed.password);
		if(parsed.username || parsed.password) {
			parsed.username = "";
			parsed.password = "";
		}
		var queryChanged = false;
		Array.from(parsed.searchParams.keys()).forEach(function(key) {
			if(SENSITIVE_QUERY_PATTERN.test(key)) {
				parsed.searchParams.set(key,"[REDACTED]");
				queryChanged = true;
			}
		});
		if(queryChanged) {
			redacted = true;
		}
		return {
			ok:true,
			url:parsed.toString(),
			redacted:redacted,
			protocol:parsed.protocol,
			origin:parsed.origin,
			pathname:parsed.pathname
		};
	}

	function redactCredentialString(input) {
		if(typeof input !== "string") {
			return input;
		}
		var output = input;
		// Redact userinfo and credential query parameters inside URLs.
		output = output.replace(/\b(?:https?|ftp):\/\/[^\s<>{}\[\]`"\\^]+/gi,function(url) {
			var info = safeUrl(url);
			return info.redacted ? info.url : url;
		});
		CREDENTIAL_VALUE_PATTERNS.forEach(function(pattern) {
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
		var haystack = (title + "\n" + tags.join(" ") + "\n" + String(fields.caption || "")).toLowerCase();
		if(fields["draft.of"] !== undefined && fields["draft.of"] !== "") {
			return "draft";
		}
		if(String(fields.draft || "").toLowerCase() === "yes") {
			return "draft";
		}
		if(Object.keys(fields).some(function(name) { return SENSITIVE_FIELD_PATTERN.test(name); })) {
			return "credential-field";
		}
		if(/(^|[/$])(?:private|privates|secret|secrets|credentials?|auth(?:entication)?|passwords?)(?:[/$]|$)/i.test(title) ||
			/(\/|^)(private|secret|credential|credentials|password|auth)(\/|$)/i.test(title) ||
			/[私秘][密]?/.test(title) || /凭据|凭证|密码|密钥/.test(title)) {
			return "protected-title";
		}
		if(tags.some(function(tag) { return /^(private|secret|confidential|credentials?|draft)$/i.test(tag); })) {
			return "protected-tag";
		}
		if(String(fields.private || "").toLowerCase() === "yes" || String(fields.confidential || "").toLowerCase() === "yes") {
			return "private-flag";
		}
		if(/private|confidential|secret/.test(haystack) && /(tag|^|\s)(private|secret|confidential)(\s|$)/i.test(tags.join(" "))) {
			return "private-tag";
		}
		return null;
	}

	function sanitizeFields(fields) {
		var output = {};
		var redactedFields = [];
		Object.keys(fields || {}).forEach(function(name) {
			var value = fields[name];
			if(SENSITIVE_FIELD_PATTERN.test(name)) {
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
			var display,target;
			if(pipe >= 0) {
				display = inner.slice(0,pipe).trim();
				target = inner.slice(pipe + 1).trim();
			} else {
				display = inner;
				target = inner;
			}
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
				addReference(refs,{kind:isExternalReference(value) ? "url" : "title",target:value.trim(),raw:name+"="+value,rule:"field:"+name});
			}
		});
		return refs;
	}

	function createRewriteOptions(options) {
		options = options || {};
		return {
			includedTitles: options.includedTitles || new Set(),
			blockedTitles: options.blockedTitles || new Set(),
			urlMap: options.urlMap || new Map(),
			noticeTitle: options.noticeTitle || NOTICE_TITLE,
			unresolvedTitle: options.unresolvedTitle || UNRESOLVED_TITLE,
			placeholderPath: options.placeholderPath || PLACEHOLDER_PATH
		};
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

	function rewriteTarget(target,name,options) {
		var raw = String(target || "").trim();
		if(!raw) {
			return raw;
		}
		// Paths already rewritten into the package must survive the second,
		// generic attribute pass and repeated verification rewrites.
		if(raw === PLACEHOLDER_PATH || /^(?:\.\.\/|\.\/)?(?:files|assets)\//.test(raw) || /^data:/i.test(raw) || /^[#?]/.test(raw)) {
			return raw;
		}
		if(isExternalReference(raw)) {
			var local = lookupUrl(options.urlMap,raw);
			if(local) {
				return local;
			}
			// Any external reference that was not collected must not remain a
			// live link in the package. Media-like attributes use the omitted
			// resource placeholder; textual links use the generic notice.
			return name === "source" || name === "src" ? options.placeholderPath : options.noticeTitle;
		}
		var baseTitle = titleFromReference(raw);
		if(options.includedTitles.has(baseTitle)) {
			return raw;
		}
		if(options.blockedTitles.has(baseTitle)) {
			return name === "source" || name === "src" ? options.placeholderPath : options.noticeTitle;
		}
		return name === "source" || name === "src" ? options.placeholderPath : options.unresolvedTitle;
	}

	function rewriteReferencesInText(text,options) {
		options = createRewriteOptions(options);
		if(typeof text !== "string" || !text) {
			return text;
		}
		var output = text;

		output = output.replace(/\[\[([^\[\]\r\n]+?)\]\]/g,function(match,inner) {
			var trimmed = inner.trim();
			var pipe = trimmed.indexOf("|");
			if(pipe >= 0) {
				var display = trimmed.slice(0,pipe).trim();
				var target = trimmed.slice(pipe + 1).trim();
				var rewrittenTarget = rewriteTarget(target,"to",options);
				if(isPackagedAssetPath(rewrittenTarget)) {
					return '<a href="' + escapeHtml(rewrittenTarget) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(display || rewrittenTarget.split("/").pop()) + "</a>";
				}
				return "[[" + display + "|" + rewrittenTarget + "]]";
			}
			var rewrittenPlain = rewriteTarget(trimmed,"to",options);
			if(isPackagedAssetPath(rewrittenPlain)) {
				return '<a href="' + escapeHtml(rewrittenPlain) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(rewrittenPlain.split("/").pop()) + "</a>";
			}
			return "[[" + rewrittenPlain + "]]";
		});

		output = output.replace(/(\[img\b(?:[^\[\]]*?)\[\s*)(?:([^|\]\r\n]*?)\|)?\s*([^\]\r\n]+?)(\s*\]\])/gi,function(match,prefix,tooltip,source,suffix) {
			return prefix + (tooltip ? tooltip + "|" : "") + rewriteTarget(source,"source",options) + suffix;
		});

		output = output.replace(/(\[ext\[(?:([^\]|]*?)\|)?\s*)([^\]]+?)(\s*\]\])/gi,function(match,prefix,tooltip,target,suffix) {
			return prefix + rewriteTarget(target,"href",options) + suffix;
		});

		output = output.replace(/\{\{\s*([^{}|][^{}]*?)\s*(?:\|\|[^}]+)?\}\}/g,function(match,target) {
			var rewritten = rewriteTarget(target.trim(),"tiddler",options);
			return "{{" + rewritten + "}}";
		});

		output = output.replace(/(<\$?[A-Za-z][\w-]*(?:\s[^>]*?)?\b(?:to|source|tiddler|src|href)\s*=\s*)(?:"([^"]*)"|'([^']*)')/gi,function(match,prefix,doubleValue,singleValue) {
			var value = doubleValue !== undefined ? doubleValue : singleValue;
			var quote = doubleValue !== undefined ? '"' : "'";
			var attrNameMatch = prefix.match(/(?:to|source|tiddler|src|href)\s*=\s*$/i);
			var attrName = attrNameMatch ? attrNameMatch[0].replace(/\s*=\s*$/,"").toLowerCase() : "to";
			return prefix + quote + rewriteTarget(value,attrName,options) + quote;
		});

		output = output.replace(/\b((?:href|src)\s*=\s*)(?:"([^"]+)"|'([^']+)')/gi,function(match,prefix,doubleValue,singleValue) {
			var value = doubleValue !== undefined ? doubleValue : singleValue;
			var quote = doubleValue !== undefined ? '"' : "'";
			var attrName = prefix.toLowerCase().indexOf("src") === 0 ? "src" : "href";
			return prefix + quote + rewriteTarget(value,attrName,options) + quote;
		});

		output = output.replace(/\b(?:https?|file|ftp|irc|news|obsidian|data|skype|mailto):[^\s<>{}\[\]`"\\^]+/gi,function(url) {
			return rewriteTarget(url.replace(/[.,;:!?)]+$/,""),"href",options);
		});

		return output;
	}

	function verifyPackageData(packageData) {
		packageData = packageData || {};
		var tiddlers = Array.isArray(packageData.tiddlers) ? packageData.tiddlers : [];
		var assets = Array.isArray(packageData.assets) ? packageData.assets : (packageData.manifest && packageData.manifest.assets) || [];
		var titleSet = new Set(tiddlers.map(function(t) { return t && t.title; }).filter(Boolean));
		var assetPaths = new Set(assets.map(function(a) { return a && a.path; }).filter(Boolean));
		var checks = [];
		var issues = [];

		function check(name,ok,details) {
			checks.push({name:name,ok:Boolean(ok),details:details || ""});
			if(!ok) {
				issues.push({check:name,details:details || ""});
			}
		}

		check("package-format",packageData.format === PACKAGE_FORMAT || (packageData.manifest && packageData.manifest.format === PACKAGE_FORMAT),"expected " + PACKAGE_FORMAT);
		check("selected-tiddlers-present",Array.isArray(packageData.selectedTitles) && packageData.selectedTitles.length > 0 && packageData.selectedTitles.every(function(title) { return titleSet.has(title); }),"");
		check("tiddler-count",tiddlers.length > 0,tiddlers.length + " tiddlers");
		check("asset-count",assets.length > 0,assets.length + " assets");

		var forbiddenOriginPatterns = [];
		if(packageData.forbiddenOrigins && Array.isArray(packageData.forbiddenOrigins)) {
			packageData.forbiddenOrigins.forEach(function(origin) { forbiddenOriginPatterns.push(new RegExp(escapeRegExp(origin),"i")); });
		}
		var serialized = JSON.stringify(packageData);
		forbiddenOriginPatterns.forEach(function(pattern) {
			check("no-original-origin:" + pattern.source,!pattern.test(serialized),"original origin must be absent from package data");
		});

		var secretHits = [];
		tiddlers.forEach(function(tiddler) {
			var scrubbed = redactCredentialString(JSON.stringify(tiddler));
			if(/\[REDACTED_CREDENTIAL\]|-----BEGIN [A-Z ]*PRIVATE KEY-----[^\n]*\[REDACTED\]/.test(scrubbed) && /(?:ghp_|github_pat_|AKIA[0-9A-Z]{16}|BEGIN [A-Z ]*PRIVATE KEY|Bearer\s+[A-Za-z0-9])/i.test(JSON.stringify(tiddler))) {
				secretHits.push(tiddler.title);
			}
			Object.keys(tiddler || {}).forEach(function(name) {
				if(SENSITIVE_FIELD_PATTERN.test(name)) {
					secretHits.push(tiddler.title + ":" + name);
				}
			});
		});
		check("no-credentials",secretHits.length === 0,secretHits.join(", "));

		var badLinks = [];
		tiddlers.forEach(function(tiddler) {
			var refs = extractReferencesFromFields(tiddler);
			refs.forEach(function(ref) {
				var target = ref.target;
				if(isExternalReference(target) && !/^data:/.test(target)) {
					badLinks.push(tiddler.title + " -> external " + target);
				} else if(ref.kind === "relative" || /^(?:\.\.\/|\.\/)?(?:files|assets)\//.test(target) || (ref.rule && ref.rule.indexOf("field:_canonical_uri") === 0 && /\.[a-z0-9]{2,5}(?:[?#].*)?$/i.test(target))) {
					var assetPath = target.split("#")[0].split("?")[0].replace(/^\.\//,"");
					if(!assetPaths.has(assetPath)) {
						badLinks.push(tiddler.title + " -> missing asset " + assetPath);
					}
				} else if(ref.kind === "title") {
					var base = titleFromReference(target);
					if(base !== NOTICE_TITLE && base !== UNRESOLVED_TITLE && !titleSet.has(base)) {
						badLinks.push(tiddler.title + " -> missing tiddler " + base);
					}
				}
			});
		});
		check("links-point-to-included-objects",badLinks.length === 0,badLinks.slice(0,20).join("; "));

		var incompleteAssets = assets.filter(function(asset) {
			return asset.status !== "complete" || !asset.path || !asset.sha256 || !asset.bytes;
		});
		check("assets-complete",incompleteAssets.length === 0,incompleteAssets.map(function(a) { return a.id || a.path; }).join(", "));

		var excludedLeak = [];
		(packageData.excludedTitles || []).forEach(function(title) {
			if(titleSet.has(title) || serialized.indexOf(title) >= 0) {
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

	function escapeRegExp(value) {
		return String(value).replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
	}

	function noticeTiddler(title,kind) {
		if(title === UNRESOLVED_TITLE) {
			return {
				title:UNRESOLVED_TITLE,
				type:"text/vnd.tiddlywiki",
				tags:"$:/tags/OfflineReadingPackage",
				text:"! 未收录引用\n\n该链接指向的对象不在本次选择与实际引用闭包中，或源知识库中不存在。为保证阅读包自包含，已将链接改写为本说明页；包内没有指向原服务器或未收录对象的链接。"
			};
		}
		return {
			title:NOTICE_TITLE,
			type:"text/vnd.tiddlywiki",
			tags:"$:/tags/OfflineReadingPackage",
			text:"! 受限引用未带入\n\n该引用属于私密笔记、未选草稿或远端凭据等不应随阅读包带走的对象。导出器按实际引用收集公开依赖，并在边界处停止遍历；此页面是包内的安全替代目标，不包含被排除对象的正文或凭据。"
		};
	}

	return {
		PACKAGE_FORMAT:PACKAGE_FORMAT,
		NOTICE_TITLE:NOTICE_TITLE,
		UNRESOLVED_TITLE:UNRESOLVED_TITLE,
		PLACEHOLDER_PATH:PLACEHOLDER_PATH,
		isExternalReference:isExternalReference,
		isDownloadableReference:isDownloadableReference,
		titleFromReference:titleFromReference,
		safeUrl:safeUrl,
		redactCredentialString:redactCredentialString,
		protectedReason:protectedReason,
		sanitizeFields:sanitizeFields,
		extractReferences:extractReferences,
		extractReferencesFromFields:extractReferencesFromFields,
		rewriteReferencesInText:rewriteReferencesInText,
		verifyPackageData:verifyPackageData,
		noticeTiddler:noticeTiddler,
		escapeRegExp:escapeRegExp
	};
});

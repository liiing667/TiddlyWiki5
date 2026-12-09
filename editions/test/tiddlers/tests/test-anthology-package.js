/*\
title: test-anthology-package.js
type: application/javascript
tags: [[$:/tags/test-spec]]

Tests for the portable anthology core and three-way import planning.

\*/

/* eslint-env node, browser, jasmine */
"use strict";

describe("portable anthology package",function() {
	var core = $tw.modules.execute("$:/plugins/tiddlywiki/anthology-package/lib/anthology-core.js");
	var dmp = $tw.modules.execute("$:/core/modules/utils/diff-match-patch/diff_match_patch.js");

	it("extracts links, images, transclusions, widgets and URLs",function() {
		var refs = core.extractReferences([
			"[[显示|目标笔记]]",
			"[img[说明|图片标题]]",
			"[ext[文档|https://example.com/doc.pdf]]",
			"<$link to=\"Widget Note\">链接</$link>",
			"{{Transcluded Note}}",
			"https://example.com/raw.png"
		].join("\n"));
		var targets = refs.map(function(ref) { return ref.target; });
		expect(targets).toContain("目标笔记");
		expect(targets).toContain("图片标题");
		expect(targets).toContain("https://example.com/doc.pdf");
		expect(targets).toContain("Widget Note");
		expect(targets).toContain("Transcluded Note");
		expect(targets).toContain("https://example.com/raw.png");
	});

	it("stops at private notes, drafts and credential tiddlers",function() {
		expect(core.protectedReason({title:"公开资料"})).toBeNull();
		expect(core.protectedReason({title:"未选草稿","draft.of":"正式资料"})).toBe("draft");
		expect(core.protectedReason({title:"Private Note",tags:"private"})).toBe("protected-tag");
		expect(core.protectedReason({title:"私密笔记"})).toBe("protected-title");
		expect(core.protectedReason({title:"$:/config/Credentials",token:"x"})).toBe("credential-field");
	});

	it("sanitizes credential fields and values",function() {
		var sanitized = core.sanitizeFields({
			title:"Public",
			text:"token=abc123secret and Bearer abcdef1234567890",
			password:"do-not-copy",
			_canonical_uri:"https://user:pass@example.com/media.png?access_token=secret"
		});
		expect(sanitized.fields.password).toBeUndefined();
		expect(sanitized.fields.text).not.toContain("abc123secret");
		expect(sanitized.fields.text).not.toContain("abcdef1234567890");
		expect(sanitized.fields._canonical_uri).not.toContain("pass");
		expect(sanitized.fields._canonical_uri).not.toContain("secret");
	});

	it("rewrites references to package paths and keeps reversible records",function() {
		var records = [];
		var rewritten = core.rewriteReferencesInText(
			"[[公开|Public Note]] [[私密|Private Note]] [img[图|https://example.com/a.png]] [ext[PDF|https://example.com/a.pdf]]",
			{
				includedTitles:new Set(["Public Note"]),
				blockedTitles:new Set(["Private Note"]),
				urlMap:new Map([
					["https://example.com/a.png","files/a.png"],
					["https://example.com/a.pdf","files/a.pdf"]
				]),
				records:records
			}
		);
		expect(rewritten).toContain("[[公开|Public Note]]");
		expect(rewritten).toContain(core.NOTICE_TITLE);
		expect(rewritten).toContain("[img[图|files/a.png]]");
		expect(rewritten).toContain("[ext[PDF|files/a.pdf]]");
		expect(rewritten).not.toContain("https://example.com");
		var restored = core.applyRewriteRecords(rewritten,records);
		expect(restored).toContain("[[私密|Private Note]]");
		expect(restored).toContain("https://example.com/a.png");
		expect(restored).toContain("https://example.com/a.pdf");
	});

	it("three-way merges text edits in different regions and flags overlapping edits",function() {
		var base = "line one\nline two\nline three\n";
		var offline = "line one\nOFFLINE line two\nline three\n";
		var online = "line one\nline two\nONLINE line three\n";
		var merged = core.threeWayMergeFields({text:base},{text:offline},{text:online},{dmp:dmp});
		expect(merged.status).toBe(core.STATUS.AUTO);
		expect(merged.fields.text).toContain("OFFLINE line two");
		expect(merged.fields.text).toContain("ONLINE line three");
		var conflict = core.threeWayMergeFields({text:base},{text:"OFFLINE replacement"},{text:"ONLINE replacement"},{dmp:dmp});
		expect(conflict.status).toBe(core.STATUS.CONFLICT);
		expect(conflict.conflicts[0].field).toBe("text");
		expect(conflict.fields.text).toBe("ONLINE replacement");
	});

	it("builds a non-destructive import preview and applies selected merge results",function() {
		var wiki = $tw.test.wiki();
		wiki.addTiddler({title:"Anthology Root",text:"base body",type:"text/vnd.tiddlywiki"});
		var metadata = {
			format:core.FORMAT,
			packageId:"test-package",
			base:{
				"Anthology Root":{
					fields:{title:"Anthology Root",text:"base body",type:"text/vnd.tiddlywiki"},
					hash:core.fieldHash({title:"Anthology Root",text:"base body",type:"text/vnd.tiddlywiki"})
				}
			},
			rewrites:{},
			selectedTitles:["Anthology Root"],
			includedTitles:["Anthology Root"]
		};
		var metadataTiddler = core.buildMetadata(metadata);
		var payload = {
			title:"Anthology Root",
			text:"offline body",
			type:"text/vnd.tiddlywiki"
		};
		var importData = {tiddlers:{}};
		importData.tiddlers["Anthology Root"] = payload;
		importData.tiddlers[core.METADATA_TITLE] = metadataTiddler;
		var incoming = ["Anthology Root",core.METADATA_TITLE];
		var context = core.prepareImportContext({
			wiki:wiki,
			importData:importData,
			tiddlers:[payload,metadataTiddler],
			incomingTiddlers:incoming,
			newFields:{},
			dmp:dmp
		});
		expect(context.newFields["offline-status-Anthology Root"]).toBe(core.STATUS.AUTO);
		expect(context.newFields["selection-Anthology Root"]).toBe("checked");
		expect(context.newFields["offline-conflict-count"]).toBe("0");
		expect(Object.prototype.hasOwnProperty.call(context.importData.tiddlers,core.METADATA_TITLE)).toBe(false);
		var importTiddler = new $tw.Tiddler({
			title:"$:/Import",
			type:"application/json",
			"plugin-type":"import",
			status:"pending"
		},context.newFields);
		var performContext = core.performImportContext({
			wiki:wiki,
			importTitle:"$:/Import",
			importTiddler:importTiddler,
			importData:context.importData,
			importReport:[]
		});
		expect(performContext.cancelled).toBeUndefined();
		expect(performContext.importData.tiddlers["Anthology Root"].text).toBe("offline body");
	});

	it("rejects a preview if the online tiddler changed after review",function() {
		var wiki = $tw.test.wiki();
		wiki.addTiddler({title:"Drift Root",text:"base body",type:"text/vnd.tiddlywiki"});
		var metadataTiddler = core.buildMetadata({
			format:core.FORMAT,
			packageId:"drift-package",
			base:{
				"Drift Root":{
					fields:{title:"Drift Root",text:"base body",type:"text/vnd.tiddlywiki"},
					hash:core.fieldHash({title:"Drift Root",text:"base body",type:"text/vnd.tiddlywiki"})
				}
			},
			rewrites:{},
			selectedTitles:["Drift Root"],
			includedTitles:["Drift Root"]
		});
		var payload = {title:"Drift Root",text:"offline body",type:"text/vnd.tiddlywiki"};
		var importData = {tiddlers:{}};
		importData.tiddlers["Drift Root"] = payload;
		importData.tiddlers[core.METADATA_TITLE] = metadataTiddler;
		var context = core.prepareImportContext({
			wiki:wiki,
			importData:importData,
			tiddlers:[payload,metadataTiddler],
			incomingTiddlers:["Drift Root",core.METADATA_TITLE],
			newFields:{},
			dmp:dmp
		});
		var importTiddler = new $tw.Tiddler({title:"$:/Import",type:"application/json","plugin-type":"import",status:"pending"},context.newFields);
		wiki.addTiddler(importTiddler);
		wiki.addTiddler({title:"Drift Root",text:"online changed after preview",type:"text/vnd.tiddlywiki"});
		var performContext = core.performImportContext({
			wiki:wiki,
			importTitle:"$:/Import",
			importTiddler:wiki.getTiddler("$:/Import"),
			importData:context.importData,
			importReport:[]
		});
		expect(performContext.cancelled).toBe(true);
		expect(performContext.stale).toBe(true);
		expect(wiki.getTiddlerText("$:/Import")).toContain("预览已过期");
		expect(wiki.getTiddlerText("Drift Root")).toBe("online changed after preview");
	});
});

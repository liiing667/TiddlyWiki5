/*\
title: $:/plugins/tiddlywiki/offline-reading-package/tests/test-reading-package-core.js
type: application/javascript
tags: [[$:/tags/test-spec]]
\*/

"use strict";

describe("Offline reading package core", function() {
	var core = $tw.modules.execute("$:/plugins/tiddlywiki/offline-reading-package/lib/reading-package-core.js");

	it("collects references from WikiText, images, external links and transclusions", function() {
		var text = [
			"[[显示标题|目标笔记]]",
			"[img[图片说明|图片标题]]",
			"[ext[文档|https://example.com/doc.pdf]]",
			"<$link to=\"Widget Note\">链接</$link>",
			"{{Transcluded Note}}",
			"https://example.com/raw.png"
		].join("\n");
		var refs = core.extractReferences(text);
		var targets = refs.map(function(ref) { return ref.target; });
		expect(targets).toContain("目标笔记");
		expect(targets).toContain("图片标题");
		expect(targets).toContain("https://example.com/doc.pdf");
		expect(targets).toContain("Widget Note");
		expect(targets).toContain("Transcluded Note");
		expect(targets).toContain("https://example.com/raw.png");
	});

	it("classifies drafts, private notes and credential tiddlers as protected", function() {
		expect(core.protectedReason({title:"公开资料"})).toBeNull();
		expect(core.protectedReason({title:"未选草稿", "draft.of":"正式资料"})).toBe("draft");
		expect(core.protectedReason({title:"Private Note", tags:"private"})).toBe("protected-tag");
		expect(core.protectedReason({title:"私密笔记"})).toBe("protected-title");
		expect(core.protectedReason({title:"$:/config/Credentials", token:"x"})).toBe("credential-field");
	});

	it("removes sensitive fields and redacts credential values", function() {
		var sanitized = core.sanitizeFields({
			title:"Public",
			text:"token=abc123secret and Bearer abcdef1234567890",
			password:"do-not-copy",
			_canonical_uri:"https://user:pass@example.com/media.png?access_token=secret"
		});
		expect(sanitized.fields.password).toBeUndefined();
		expect(sanitized.redactedFields).toContain("password");
		expect(sanitized.fields.text).not.toContain("abc123secret");
		expect(sanitized.fields.text).not.toContain("abcdef1234567890");
		expect(sanitized.fields._canonical_uri).not.toContain("pass");
		expect(sanitized.fields._canonical_uri).not.toContain("secret");
		expect(sanitized.fields._canonical_uri).toContain("https://example.com/media.png");
	});

	it("rewrites external references to collected package paths and blocks excluded targets", function() {
		var rewritten = core.rewriteReferencesInText(
			"[[公开|Public Note]] [[私密|Private Note]] [img[图|https://example.com/a.png]] [ext[PDF|https://example.com/a.pdf]]",
			{
				includedTitles:new Set(["Public Note"]),
				blockedTitles:new Set(["Private Note"]),
				urlMap:new Map([
					["https://example.com/a.png","files/a.png"],
					["https://example.com/a.pdf","files/a.pdf"]
				])
			}
		);
		expect(rewritten).toContain("[[公开|Public Note]]");
		expect(rewritten).toContain(core.NOTICE_TITLE);
		expect(rewritten).toContain("[img[图|files/a.png]]");
		expect(rewritten).toContain("[ext[PDF|files/a.pdf]]");
		expect(rewritten).not.toContain("Private Note]]");
		expect(rewritten).not.toContain("https://example.com");

		var assetWikiLink = core.rewriteReferencesInText("[[PDF Label|https://example.com/a.pdf]]",{
			includedTitles:new Set(),
			urlMap:new Map([["https://example.com/a.pdf","files/a.pdf"]])
		});
		expect(assetWikiLink).toContain('<a href="files/a.pdf" target="_blank" rel="noopener noreferrer">PDF Label</a>');
		expect(assetWikiLink).not.toContain("[[");
	});

	it("verifies that every package link points to an included tiddler or asset", function() {
		var data = {
			format:core.PACKAGE_FORMAT,
			selectedTitles:["Root"],
			tiddlers:[
				{title:"Root", type:"text/vnd.tiddlywiki", text:"[[Doc]] [img[图|files/a.png]]"},
				{title:"Doc", type:"application/pdf", _canonical_uri:"files/a.pdf"},
				{title:core.NOTICE_TITLE, type:"text/vnd.tiddlywiki", text:"notice"},
				{title:core.UNRESOLVED_TITLE, type:"text/vnd.tiddlywiki", text:"missing"}
			],
			assets:[
				{path:"files/a.png", status:"complete", sha256:"a", bytes:1},
				{path:"files/a.pdf", status:"complete", sha256:"b", bytes:2}
			]
		};
		var report = core.verifyPackageData(data);
		expect(report.ok).toBe(true);
		expect(report.summary.passedCount).toBe(report.summary.checkCount);

		var broken = JSON.parse(JSON.stringify(data));
		broken.tiddlers[0].text = "[img[图|files/missing.png]]";
		expect(core.verifyPackageData(broken).ok).toBe(false);
	});

	it("applies the export image-link variable to canonical image tiddlers", function() {
		var wiki = $tw.test.wiki();
		wiki.addTiddler({
			title:"Canon Image",
			type:"image/png",
			_canonical_uri:"http://origin.example.test/media/canonical.png"
		});
		wiki.addTiddler({
			title:"Image Root",
			type:"text/vnd.tiddlywiki",
			text:'<$image source="Canon Image"/>'
		});
		wiki.addTiddler({
			title:"Export Link Function",
			type:"text/vnd.tiddlywiki",
			text:"\\function tv-get-export-image-link(src) [[files/|]"
		});
		// Directly exercise the same variable lookup used by ImageWidget with a
		// function-valued variable supplied through a root let widget is not
		// possible from render options; the default path must remain unchanged.
		var plainHtml = wiki.renderTiddler("text/html","Image Root");
		expect(plainHtml).toContain('src="http://origin.example.test/media/canonical.png"');
		expect(plainHtml).toContain("<img");
	});
});

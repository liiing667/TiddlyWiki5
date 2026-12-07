/*\
title: test-import-batch.js
type: application/javascript
tags: [[$:/tags/test-spec]]

Tests for atomic batch imports via the navigator widget, and for syncer handling of read-only connections

\*/
"use strict";

describe("Batch import mechanism", function() {

	var NavigatorWidget = require("$:/core/modules/widgets/navigator.js").navigator;

	var IMPORT_TITLE = "$:/Import";

	function makeNavigator(wiki) {
		var navigator = new NavigatorWidget({type: "navigator", attributes: {}},{wiki: wiki});
		navigator.execute();
		return navigator;
	}

	function importPackage(navigator,tiddlers) {
		navigator.handleImportTiddlersEvent({
			type: "tm-import-tiddlers",
			param: JSON.stringify(tiddlers),
			paramObject: {autoOpenOnImport: "no"}
		});
	}

	function performImport(navigator) {
		navigator.handlePerformImportEvent({
			type: "tm-perform-import",
			param: IMPORT_TITLE
		});
	}

	function samplePackage() {
		return [
			{title: "First Note", text: "alpha", tags: "one"},
			{title: "Second Note", text: "beta"},
			{title: "Third Note", text: "gamma"}
		];
	}

	var rejectingHook;

	afterEach(function() {
		if(rejectingHook) {
			$tw.hooks.removeHook("th-importing-tiddler",rejectingHook);
			rejectingHook = null;
		}
	});

	it("should import all selected tiddlers together when the batch validates", function() {
		var wiki = $tw.test.wiki(),
			navigator = makeNavigator(wiki);
		importPackage(navigator,samplePackage());
		performImport(navigator);
		// All three tiddlers should be in the store
		expect(wiki.getTiddlerText("First Note")).toBe("alpha");
		expect(wiki.getTiddlerText("Second Note")).toBe("beta");
		expect(wiki.getTiddlerText("Third Note")).toBe("gamma");
		// The import tiddler should have been replaced by a report carrying the batch manifest
		var report = wiki.getTiddler(IMPORT_TITLE);
		expect(report.fields["status"]).toBe("complete");
		expect(report.fields["plugin-type"]).toBe("import");
		var manifest = JSON.parse(report.fields["import-batch"]);
		expect(Object.keys(manifest.tiddlers).sort()).toEqual(["First Note","Second Note","Third Note"]);
		expect(manifest.tiddlers["First Note"]).toBe(null);
	});

	it("should import nothing when a hook rejects a tiddler midway through the batch", function() {
		var wiki = $tw.test.wiki(),
			navigator = makeNavigator(wiki);
		// Reject the second tiddler of the package
		rejectingHook = function(tiddler) {
			return tiddler.fields.title === "Second Note" ? null : tiddler;
		};
		$tw.hooks.addHook("th-importing-tiddler",rejectingHook);
		importPackage(navigator,samplePackage());
		performImport(navigator);
		// None of the tiddlers should have reached the store, not even the first one that was validated before the rejection
		expect(wiki.tiddlerExists("First Note")).toBe(false);
		expect(wiki.tiddlerExists("Second Note")).toBe(false);
		expect(wiki.tiddlerExists("Third Note")).toBe(false);
		// The pending import should be retained, with the rejected tiddler deselected and annotated
		var importTiddler = wiki.getTiddler(IMPORT_TITLE);
		expect(importTiddler.fields["status"]).toBe("pending");
		expect(importTiddler.fields["selection-Second Note"]).toBe("unchecked");
		expect(importTiddler.fields["message-Second Note"]).toContain("Rejected");
		// The pending content should still contain all three tiddlers
		var importData = wiki.getTiddlerData(IMPORT_TITLE,{});
		expect(Object.keys(importData.tiddlers).sort()).toEqual(["First Note","Second Note","Third Note"]);
	});

	it("should treat errors thrown by the hook as a rejection of the batch", function() {
		var wiki = $tw.test.wiki(),
			navigator = makeNavigator(wiki);
		rejectingHook = function(tiddler) {
			if(tiddler.fields.title === "Second Note") {
				throw "hook exploded";
			}
			return tiddler;
		};
		$tw.hooks.addHook("th-importing-tiddler",rejectingHook);
		importPackage(navigator,samplePackage());
		performImport(navigator);
		expect(wiki.tiddlerExists("First Note")).toBe(false);
		var importTiddler = wiki.getTiddler(IMPORT_TITLE);
		expect(importTiddler.fields["status"]).toBe("pending");
		expect(importTiddler.fields["message-Second Note"]).toContain("hook exploded");
	});

	it("should publish the retained batch after the selection is restored in the preview", function() {
		var wiki = $tw.test.wiki(),
			navigator = makeNavigator(wiki),
			reject = true;
		rejectingHook = function(tiddler) {
			return (reject && tiddler.fields.title === "Second Note") ? null : tiddler;
		};
		$tw.hooks.addHook("th-importing-tiddler",rejectingHook);
		importPackage(navigator,samplePackage());
		performImport(navigator);
		expect(wiki.tiddlerExists("First Note")).toBe(false);
		// Fix the underlying problem and restore the selection of the rejected tiddler in the import preview
		reject = false;
		wiki.addTiddler(new $tw.Tiddler(wiki.getTiddler(IMPORT_TITLE),{"selection-Second Note": "checked"}));
		performImport(navigator);
		// The entire batch should now be published
		expect(wiki.getTiddlerText("First Note")).toBe("alpha");
		expect(wiki.getTiddlerText("Second Note")).toBe("beta");
		expect(wiki.getTiddlerText("Third Note")).toBe("gamma");
		expect(wiki.getTiddler(IMPORT_TITLE).fields["status"]).toBe("complete");
	});

	it("should retract a published batch, removing added tiddlers and restoring overwritten ones", function() {
		var wiki = $tw.test.wiki(),
			navigator = makeNavigator(wiki);
		// Pre-existing tiddler that will be overwritten by the import
		wiki.addTiddler({title: "First Note", text: "original", tags: "keepme"});
		importPackage(navigator,samplePackage());
		performImport(navigator);
		expect(wiki.getTiddlerText("First Note")).toBe("alpha");
		expect(wiki.tiddlerExists("Second Note")).toBe(true);
		// Retract the batch
		navigator.handleRetractImportEvent({
			type: "tm-retract-import",
			param: IMPORT_TITLE
		});
		// The overwritten tiddler should be restored, and the added tiddlers removed
		var restored = wiki.getTiddler("First Note");
		expect(restored.fields.text).toBe("original");
		expect(restored.fields.tags).toEqual(["keepme"]);
		expect(wiki.tiddlerExists("Second Note")).toBe(false);
		expect(wiki.tiddlerExists("Third Note")).toBe(false);
		// The report should record the retraction and no longer offer a manifest
		var report = wiki.getTiddler(IMPORT_TITLE);
		expect(report.fields["status"]).toBe("retracted");
		expect(report.fields["import-batch"]).toBe(undefined);
		// A second retraction should be a no-op
		navigator.handleRetractImportEvent({
			type: "tm-retract-import",
			param: IMPORT_TITLE
		});
		expect(wiki.getTiddlerText("First Note")).toBe("original");
	});

});

describe("Syncer handling of failed saves", function() {

	function makeSyncer(wiki,adaptor) {
		return new $tw.Syncer({
			wiki: wiki,
			syncadaptor: adaptor,
			disableUI: true,
			logging: false
		});
	}

	it("should keep a tiddler dirty when the adaptor fails the save (eg read-only connection)", function(done) {
		var wiki = $tw.test.wiki();
		wiki.addTiddler({title: "$:/config/SyncFilter", text: "[!is[system]]"});
		var saveAttempts = 0,
			fakeAdaptor = {
				isReady: function() {return true;},
				getTiddlerInfo: function() {return null;},
				saveTiddler: function(tiddler,callback) {
					saveAttempts++;
					callback($tw.language.getString("Error/ReadOnlySync"));
				}
			},
			syncer = makeSyncer(wiki,fakeAdaptor);
		wiki.addTiddler({title: "Note", text: "content"});
		// Change events are dispatched on the next tick, so wait for the save attempt
		setTimeout(function() {
			// The save should have been attempted, and failed
			expect(saveAttempts).toBe(1);
			// The tiddler must not be recorded as synced, and the wiki must remain dirty
			expect(syncer.tiddlerInfo["Note"]).toBe(undefined);
			expect(syncer.isDirty()).toBe(true);
			// Stop the error retry timer
			clearTimeout(syncer.taskTimerId);
			done();
		},50);
	});

	it("should mark a tiddler as synced when the adaptor saves it successfully", function(done) {
		var wiki = $tw.test.wiki();
		wiki.addTiddler({title: "$:/config/SyncFilter", text: "[!is[system]]"});
		var fakeAdaptor = {
				isReady: function() {return true;},
				getTiddlerInfo: function() {return null;},
				saveTiddler: function(tiddler,callback) {
					callback(null,{bag: "bag"},1);
				}
			},
			syncer = makeSyncer(wiki,fakeAdaptor);
		wiki.addTiddler({title: "Note", text: "content"});
		setTimeout(function() {
			expect(syncer.tiddlerInfo["Note"]).toBeDefined();
			expect(syncer.isDirty()).toBe(false);
			clearTimeout(syncer.taskTimerId);
			done();
		},50);
	});

});

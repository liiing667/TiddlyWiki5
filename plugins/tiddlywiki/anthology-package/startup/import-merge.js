/*\
title: $:/plugins/tiddlywiki/anthology-package/startup/import-merge.js
type: application/javascript
module-type: startup

Wire the portable anthology three-way merge into TiddlyWiki's ordinary
tm-import-tiddlers / tm-perform-import flow.
\*/

"use strict";

exports.name = "anthology-import-merge";
exports.platforms = ["browser","node"];
exports.synchronous = true;

exports.startup = function() {
	var core = require("$:/plugins/tiddlywiki/anthology-package/lib/anthology-core.js");
	var dmp;
	try {
		dmp = require("$:/core/modules/utils/diff-match-patch/diff_match_patch.js");
	} catch(err) {
		dmp = null;
	}
	$tw.anthology = {
		core:core,
		dmp:dmp,
		prepareImport:function(context) {
			context.dmp = dmp;
			return core.prepareImportContext(context);
		},
		performImport:function(context) {
			return core.performImportContext(context);
		}
	};
	$tw.hooks.addHook("th-importing-tiddlers",function(context) {
		context.dmp = dmp;
		return core.prepareImportContext(context);
	});
	$tw.hooks.addHook("th-performing-import",function(context) {
		return core.performImportContext(context);
	});
};

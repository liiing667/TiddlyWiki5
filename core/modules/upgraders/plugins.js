/*\
title: $:/core/modules/upgraders/plugins.js
type: application/javascript
module-type: upgrader

Upgrader module that checks that plugins are newer than any already installed version

\*/

"use strict";

var UpgradePreview = require("$:/core/modules/upgrade-preview.js").UpgradePreview;

var UPGRADE_LIBRARY_TITLE = "$:/UpgradeLibrary";

var BLOCKED_PLUGINS = {
	"$:/themes/tiddlywiki/stickytitles": {
		versions: ["*"]
	},
	"$:/plugins/tiddlywiki/fullscreen": {
		versions: ["*"]
	}
};

exports.upgrade = function(wiki,titles,tiddlers) {
	var messages = {},
		upgradeLibrary,
		getLibraryTiddler = function(title) {
			if(!upgradeLibrary) {
				upgradeLibrary = wiki.getTiddlerData(UPGRADE_LIBRARY_TITLE,{});
				upgradeLibrary.tiddlers = upgradeLibrary.tiddlers || {};
			}
			return upgradeLibrary.tiddlers[title];
		};

	// Go through all the incoming tiddlers
	$tw.utils.each(titles,function(title) {
		var incomingTiddler = tiddlers[title];
		// Check if we're dealing with a plugin
		if(incomingTiddler && incomingTiddler["plugin-type"]) {
			// Check whether the plugin contains JS modules
			var requiresReload = wiki.doesPluginInfoRequireReload($tw.utils.parseJSONSafe(incomingTiddler.text)) ? (wiki.getTiddlerText("$:/language/ControlPanel/Plugins/PluginWillRequireReload") + " ") : "";
			messages[title] = requiresReload;
			if(incomingTiddler.version) {
				// Select the best package from the incoming payload and the upgrade
				// library. The library is curated, but an old library copy must not
				// replace a newer incoming package or bypass the installed check.
				var libraryTiddler = getLibraryTiddler(title);
				var existingTiddler = wiki.getTiddler(title);
				var selection = UpgradePreview.selectPackageCandidate({
					title: title,
					incoming: incomingTiddler,
					library: libraryTiddler,
					installed: existingTiddler
				});
				if(selection.rejected) {
					// Reject the selected downgrade by blanking all its fields.
					tiddlers[title] = Object.create(null);
					messages[title] = $tw.language.getString("Import/Upgrader/Plugins/Suppressed/Version",{
						variables: {
							incoming: selection.selected ? selection.selected.version : incomingTiddler.version,
							existing: selection.installedVersion || (existingTiddler && existingTiddler.fields.version)
						}
					});
					return;
				}
				// Use the curated library copy when it is the selected candidate.
				if(selection.selected && selection.selected.source === "upgrade-library" && libraryTiddler !== incomingTiddler) {
					tiddlers[title] = libraryTiddler;
					messages[title] = requiresReload + $tw.language.getString("Import/Upgrader/Plugins/Upgraded",{
						variables: {incoming: incomingTiddler.version, upgraded: libraryTiddler.version}
					});
					return;
				}
			}
			// Check whether the plugin is on the blocked list
			var blockInfo = BLOCKED_PLUGINS[title];
			if(blockInfo) {
				if(blockInfo.versions.indexOf("*") !== -1 || (incomingTiddler.version && blockInfo.versions.indexOf(incomingTiddler.version) !== -1)) {
					tiddlers[title] = Object.create(null);
					messages[title] = $tw.language.getString("Import/Upgrader/Plugins/Suppressed/Incompatible");
					return;
				}
			}
		}
	});
	return messages;
};

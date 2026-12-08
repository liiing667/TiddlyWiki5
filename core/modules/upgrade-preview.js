/*\
title: $:/core/modules/upgrade-preview.js
type: application/javascript
module-type: global

Shared planning helpers for trustworthy plugin and theme upgrade previews.

The planner is deliberately side-effect free: it selects a package candidate,
resolves the dependency closure and reports which user shadow overrides must
survive activation. The caller performs the transactional store/switch work
and verifies the resulting shadow registration.

\*/

"use strict";

var UPGRADE_LIBRARY_TITLE = "$:/UpgradeLibrary";

function fieldsOf(tiddlerOrFields) {
	if(!tiddlerOrFields) {
		return null;
	}
	return tiddlerOrFields.fields || tiddlerOrFields;
}

function compareVersions(versionA,versionB) {
	return $tw.utils.compareVersions(versionA || "0.0.0",versionB || "0.0.0");
}

function parseDependents(fields) {
	return $tw.utils.parseStringArray((fields && fields.dependents) || "");
}

/*
Choose the package that should represent a title in an upgrade preview.

The incoming payload and the upgrade library are both candidates. The library
is a convenience source of compatible packages, but it must never bypass the
installed-version check by being selected unconditionally. When versions are
equal the library candidate wins because it is the curated upgrade copy.
*/
function selectPackageCandidate(options) {
	var title = options.title,
		incoming = fieldsOf(options.incoming),
		library = fieldsOf(options.library),
		installedFields = fieldsOf(options.installed),
		candidates = [],
		best = null;

	function addCandidate(source,fields) {
		if(fields && fields.title === title && fields["plugin-type"] && fields.version) {
			candidates.push({
				source: source,
				fields: fields,
				version: fields.version
			});
		}
	}

	addCandidate("incoming",incoming);
	addCandidate("upgrade-library",library);

	$tw.utils.each(candidates,function(candidate) {
		if(!best) {
			best = candidate;
			return;
		}
		var comparison = compareVersions(candidate.version,best.version);
		if(comparison > 0 || (comparison === 0 && candidate.source === "upgrade-library")) {
			best = candidate;
		}
	});

	var installedVersion = installedFields && installedFields.version ? installedFields.version : null;

	var result = {
		title: title,
		candidates: candidates,
		selected: best,
		installedVersion: installedVersion || null,
		decision: "no-version-candidate",
		rejected: false,
		reason: null
	};

	if(best && installedVersion) {
		if(compareVersions(best.version,installedVersion) < 0) {
			result.decision = "downgrade-rejected";
			result.rejected = true;
			result.reason = "downgrade";
			result.selected = null;
		} else if(compareVersions(best.version,installedVersion) === 0) {
			result.decision = "reinstall";
		} else {
			result.decision = "upgrade";
		}
	} else if(best) {
		result.decision = "initial-install";
	}

	return result;
}

/*
Resolve a plugin/theme dependency closure.

`candidates` is an optional title -> fields map for packages that are part of
a pending import preview but have not yet been added to the wiki.
*/
function resolveDependencyClosure(wiki,rootTitles,options) {
	options = options || {};
	var candidates = options.candidates || Object.create(null),
		plugins = [],
		seen = Object.create(null),
		missing = [],
		invalid = [];

	function getFields(title) {
		if(Object.prototype.hasOwnProperty.call(candidates,title)) {
			return fieldsOf(candidates[title]);
		}
		var tiddler = wiki.getTiddler(title);
		return tiddler ? tiddler.fields : null;
	}

	function visit(title,requestedBy) {
		if(!title || seen[title]) {
			return;
		}
		var fields = getFields(title);
		if(!fields) {
			missing.push({title: title,requestedBy: requestedBy || null});
			// Mark the title as visited so a cycle cannot repeat the missing entry.
			seen[title] = true;
			return;
		}
		if(!fields["plugin-type"]) {
			invalid.push({title: title,reason: "not-a-plugin",requestedBy: requestedBy || null});
			seen[title] = true;
			return;
		}
		seen[title] = true;
		plugins.push(title);
		$tw.utils.each(parseDependents(fields),function(dependencyTitle) {
			visit(dependencyTitle,title);
		});
	}

	$tw.utils.each(rootTitles || [],function(title) {
		visit(title,null);
	});

	return {
		plugins: plugins,
		missing: missing,
		invalid: invalid,
		ok: missing.length === 0 && invalid.length === 0
	};
}

function getPluginConstituents(wiki,title,fields) {
	var pluginInfo = wiki.getPluginInfo ? wiki.getPluginInfo(title) : null;
	if(pluginInfo && pluginInfo.tiddlers) {
		return pluginInfo.tiddlers;
	}
	var pluginFields = fields || (wiki.getTiddler(title) ? wiki.getTiddler(title).fields : null);
	if(pluginFields && pluginFields.text) {
		var data = $tw.utils.parseJSONSafe(pluginFields.text,null);
		return (data && data.tiddlers) || {};
	}
	return {};
}

/*
List real (non-shadow) tiddlers that override shadow entries supplied by a
plugin closure. These entries must never be deleted or reset by activation.
*/
function findPreservedOverrides(wiki,pluginTitles) {
	var overrides = [];
	$tw.utils.each(pluginTitles,function(pluginTitle) {
		var constituents = getPluginConstituents(wiki,pluginTitle);
		$tw.utils.each(constituents,function(constituent,constituentTitle) {
			if(constituentTitle && wiki.tiddlerExists(constituentTitle)) {
				overrides.push({
					title: constituentTitle,
					sourcePlugin: pluginTitle
				});
			}
		});
	});
	return overrides;
}

/*
Build a complete theme-switch preview without changing `$:/theme` or the
registered plugin shadows.
*/
function planThemeSwitch(wiki,rootTitle,options) {
	options = options || {};
	var closure = resolveDependencyClosure(wiki,[rootTitle],{
		candidates: options.candidates
	});
	var preservedOverrides = findPreservedOverrides(wiki,closure.plugins);
	var versionProblems = [];

	if(options.rejectDowngrades) {
		$tw.utils.each(closure.plugins,function(pluginTitle) {
			var tiddler = wiki.getTiddler(pluginTitle);
			if(tiddler && tiddler.hasField("version") && options.expectedVersions && options.expectedVersions[pluginTitle]) {
				if(compareVersions(tiddler.fields.version,options.expectedVersions[pluginTitle]) < 0) {
					versionProblems.push({title: pluginTitle,reason: "downgrade"});
				}
			}
		});
	}

	return {
		rootTitle: rootTitle,
		pluginType: options.pluginType || "theme",
		ok: closure.ok && versionProblems.length === 0,
		closure: closure,
		plugins: closure.plugins,
		missingDependencies: closure.missing,
		invalidPlugins: closure.invalid,
		versionProblems: versionProblems,
		preservedOverrides: preservedOverrides,
		markerTitles: options.markerTitles || []
	};
}

/*
Verify that an activation actually exposed the expected shadow entries in the
target wiki. This is the result check that turns a registration call into a
trustworthy activation result.
*/
function verifyActivation(wiki,rootTitle,pluginTitles,options) {
	options = options || {};
	var checks = [],
		failures = [];

	function check(name,ok,details) {
		checks.push({name: name,ok: Boolean(ok),details: details || ""});
		if(!ok) {
			failures.push({name: name,details: details || ""});
		}
	}

	check("root-plugin-info",Boolean(wiki.getPluginInfo(rootTitle)),rootTitle);

	$tw.utils.each(pluginTitles,function(pluginTitle) {
		var info = wiki.getPluginInfo(pluginTitle);
		check("plugin-info:" + pluginTitle,Boolean(info && info.tiddlers),pluginTitle);
		if(info && info.tiddlers) {
			var firstTitle = Object.keys(info.tiddlers)[0];
			if(firstTitle) {
				check("shadow-registered:" + firstTitle,
					wiki.isShadowTiddler(firstTitle) && wiki.getShadowSource(firstTitle) === pluginTitle,
					wiki.getShadowSource(firstTitle) || "not a shadow");
			}
		}
	});

	$tw.utils.each(options.markerTitles || [],function(markerTitle) {
		var source = wiki.getShadowSource(markerTitle);
		var text = wiki.getTiddlerText(markerTitle,"");
		check("marker-shadow:" + markerTitle,Boolean(source) && (source === rootTitle || pluginTitles.indexOf(source) !== -1),
			"source=" + source + "; text=" + String(text).slice(0,120));
		if(options.expectedMarkerText && text !== options.expectedMarkerText) {
			// A user override may legitimately replace marker text. Callers can
			// pass expectedOverrideText for that case; otherwise report mismatch.
			if(!(options.userOverrideTitles && options.userOverrideTitles.indexOf(markerTitle) !== -1 && wiki.tiddlerExists(markerTitle))) {
				check("marker-text:" + markerTitle,false,"expected " + options.expectedMarkerText + ", got " + text);
			}
		}
	});

	if(options.registeredTitles) {
		$tw.utils.each(options.expectedRegisteredTitles || pluginTitles,function(pluginTitle) {
			check("registered:" + pluginTitle,options.registeredTitles.indexOf(pluginTitle) !== -1,pluginTitle);
		});
	}

	return {
		ok: failures.length === 0,
		checks: checks,
		failures: failures
	};
}

var UpgradePreview = {
	UPGRADE_LIBRARY_TITLE: UPGRADE_LIBRARY_TITLE,
	compareVersions: compareVersions,
	fieldsOf: fieldsOf,
	selectPackageCandidate: selectPackageCandidate,
	resolveDependencyClosure: resolveDependencyClosure,
	findPreservedOverrides: findPreservedOverrides,
	planThemeSwitch: planThemeSwitch,
	verifyActivation: verifyActivation
};

exports.UpgradePreview = UpgradePreview;

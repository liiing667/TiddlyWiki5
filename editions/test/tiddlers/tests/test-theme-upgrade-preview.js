/*\
title: test-theme-upgrade-preview.js
type: application/javascript
tags: [[$:/tags/test-spec]]

Tests for trustworthy theme/package upgrade previews: version selection in
the plugin upgrader, per-wiki PluginSwitcher activation, dependency preflight,
rollback and preservation of user override tiddlers.

\*/

"use strict";

describe("theme upgrade preview",function() {
	const UPGRADER_TITLE = "$:/core/modules/upgraders/plugins.js";
	const THEME_OLD = "$:/themes/test/aurora-old";
	const THEME_NEW = "$:/themes/test/aurora-new";
	const MISSING_DEPENDENCY = "$:/plugins/test/missing-theme-runtime";
	const RUNTIME_DEPENDENCY = "$:/plugins/test/theme-runtime";
	const SHARED_BRAND = "$:/test/shared-brand.css";
	const OLD_ONLY = "$:/test/old-only-shadow";
	const NEW_MARKER = THEME_NEW + "/activation-marker";
	const OLD_MARKER = THEME_OLD + "/activation-marker";

	function getUpgrader() {
		return require(UPGRADER_TITLE);
	}

	function addTheme(wiki,title,version,markerText,options) {
		options = options || {};
		const markerTitle = title + "/activation-marker";
		const tiddlers = {};
		tiddlers[markerTitle] = {
			title: markerTitle,
			text: markerText,
			type: "text/css",
			tags: ["$:/tags/Stylesheet"],
			"activation-marker": "yes"
		};
		tiddlers[SHARED_BRAND] = {
			title: SHARED_BRAND,
			text: "shadow-brand-" + version,
			type: "text/css",
			tags: ["$:/tags/Stylesheet"]
		};
		if(title === THEME_OLD) {
			tiddlers[OLD_ONLY] = {
				title: OLD_ONLY,
				text: "old-only-shadow-value"
			};
		}
		if(options.extraTiddlers) {
			$tw.utils.each(options.extraTiddlers,function(fields,title) {
				tiddlers[title] = fields;
			});
		}
		wiki.addTiddler({
			title: title,
			type: "application/json",
			"plugin-type": "theme",
			version: version,
			dependents: options.dependents || "",
			text: JSON.stringify({tiddlers: tiddlers})
		});
		wiki.readPluginInfo([title]);
		return markerTitle;
	}

	function createInstance(markerPrefix,dependency) {
		const wiki = new $tw.Wiki();
		addTheme(wiki,THEME_OLD,"1.0.0",markerPrefix + "-OLD-MARKER");
		addTheme(wiki,THEME_NEW,"2.0.0",markerPrefix + "-NEW-MARKER",{
			dependents: dependency || ""
		});
		wiki.addTiddler({title: SHARED_BRAND,text: markerPrefix + "-USER-BRAND-OVERRIDE"});
		// A user override of an old-only shadow must remain as a real tiddler
		// after the old theme's shadows are unregistered.
		wiki.addTiddler({title: OLD_ONLY,text: markerPrefix + "-USER-OLD-ONLY-OVERRIDE"});
		wiki.addTiddler({title: "$:/theme",text: THEME_OLD});
		const switcher = new $tw.PluginSwitcher({
			wiki: wiki,
			pluginType: "theme",
			controllerTitle: "$:/theme",
			defaultPlugins: [THEME_OLD]
		});
		return {wiki: wiki,switcher: switcher};
	}

	function addUpgradeLibrary(wiki,packages) {
		const tiddlers = {};
		$tw.utils.each(packages,function(pkg,title) {
			tiddlers[title] = pkg;
		});
		wiki.addTiddler({
			title: "$:/UpgradeLibrary",
			type: "application/json",
			text: JSON.stringify({tiddlers: tiddlers})
		});
	}

	it("rejects an old package selected from the upgrade library against the installed version",function() {
		const wiki = new $tw.Wiki();
		const title = "$:/themes/test/aurora";
		wiki.addTiddler({
			title: title,
			type: "application/json",
			"plugin-type": "theme",
			version: "2.0.0",
			text: JSON.stringify({tiddlers: {}})
		});
		addUpgradeLibrary(wiki,{
			[title]: {
				title: title,
				type: "application/json",
				"plugin-type": "theme",
				version: "0.9.0",
				text: JSON.stringify({tiddlers: {}})
			}
		});
		const incoming = {
			[title]: {title: title,"plugin-type": "theme",version: "1.5.0"}
		};
		const messages = getUpgrader().upgrade(wiki,Object.keys(incoming),incoming);
		expect(Object.keys(incoming[title]).length).toBe(0);
		expect(messages[title]).toContain("Blocked plugin");
		expect(messages[title]).toContain("1.5.0");
		expect(messages[title]).toContain("2.0.0");
	});

	it("uses a newer incoming package instead of an old upgrade-library copy",function() {
		const wiki = new $tw.Wiki();
		const title = "$:/themes/test/aurora";
		wiki.addTiddler({
			title: title,
			type: "application/json",
			"plugin-type": "theme",
			version: "1.0.0",
			text: JSON.stringify({tiddlers: {}})
		});
		addUpgradeLibrary(wiki,{
			[title]: {title: title,"plugin-type": "theme",version: "2.0.0"}
		});
		const incoming = {
			[title]: {title: title,"plugin-type": "theme",version: "3.0.0"}
		};
		getUpgrader().upgrade(wiki,Object.keys(incoming),incoming);
		expect(incoming[title].version).toBe("3.0.0");
	});

	it("replaces an older incoming package with a newer curated library package",function() {
		const wiki = new $tw.Wiki();
		const title = "$:/themes/test/aurora";
		wiki.addTiddler({
			title: title,
			type: "application/json",
			"plugin-type": "theme",
			version: "1.0.0",
			text: JSON.stringify({tiddlers: {}})
		});
		addUpgradeLibrary(wiki,{
			[title]: {title: title,"plugin-type": "theme",version: "2.1.0"}
		});
		const incoming = {
			[title]: {title: title,"plugin-type": "theme",version: "0.9.0"}
		};
		const messages = getUpgrader().upgrade(wiki,Object.keys(incoming),incoming);
		expect(incoming[title].version).toBe("2.1.0");
		expect(messages[title]).toContain("Upgraded plugin");
		expect(messages[title]).toContain("0.9.0");
		expect(messages[title]).toContain("2.1.0");
	});

	it("switches shadow entries only in the supplied independent wiki instance",function() {
		const instanceA = createInstance("A");
		const instanceB = createInstance("B");

		expect(instanceA.wiki.getShadowSource(OLD_MARKER)).toBe(THEME_OLD);
		expect(instanceB.wiki.getShadowSource(OLD_MARKER)).toBe(THEME_OLD);

		instanceA.wiki.addTiddler({title: "$:/theme",text: THEME_NEW});
		const resultA = instanceA.switcher.switchPlugins();

		expect(resultA.ok).toBe(true);
		expect(resultA.rootTitle).toBe(THEME_NEW);
		expect(instanceA.wiki.getShadowSource(NEW_MARKER)).toBe(THEME_NEW);
		expect(instanceA.wiki.getTiddlerText(NEW_MARKER)).toBe("A-NEW-MARKER");
		expect(instanceA.wiki.getShadowSource(OLD_MARKER)).toBeFalsy();

		// Instance B remains on its original theme and has not received A's switch.
		expect(instanceB.wiki.getShadowSource(OLD_MARKER)).toBe(THEME_OLD);
		expect(instanceB.wiki.getTiddlerText(OLD_MARKER)).toBe("B-OLD-MARKER");
		expect(instanceB.wiki.getShadowSource(NEW_MARKER)).toBeFalsy();
		expect(instanceB.wiki.getTiddlerText("$:/theme")).toBe(THEME_OLD);

		// The process-global test wiki is not used as the switch target.
		expect($tw.wiki.isShadowTiddler(NEW_MARKER)).toBe(false);
	});

	it("keeps the original theme when a preview is cancelled",function() {
		const instance = createInstance("Cancel");
		const plan = instance.switcher.preview(THEME_NEW);
		expect(plan.ok).toBe(true);
		expect(instance.wiki.getTiddlerText("$:/theme")).toBe(THEME_OLD);
		expect(instance.wiki.getShadowSource(NEW_MARKER)).toBeFalsy();
		// A preview is side-effect free: the active registration remains old.
		expect(instance.switcher.activeRootTitle).toBe(THEME_OLD);
		expect(instance.wiki.getShadowSource(OLD_MARKER)).toBe(THEME_OLD);
	});

	it("rejects a theme with missing dependencies without half-activating it",function() {
		const wiki = new $tw.Wiki();
		addTheme(wiki,THEME_OLD,"1.0.0","MissingDep-OLD");
		addTheme(wiki,THEME_NEW,"2.0.0","MissingDep-NEW",{dependents: MISSING_DEPENDENCY});
		wiki.addTiddler({title: "$:/theme",text: THEME_OLD});
		const switcher = new $tw.PluginSwitcher({
			wiki: wiki,
			pluginType: "theme",
			controllerTitle: "$:/theme",
			defaultPlugins: [THEME_OLD]
		});

		wiki.addTiddler({title: "$:/theme",text: THEME_NEW});
		const result = switcher.switchPlugins();

		expect(result.ok).toBe(false);
		expect(result.stage).toBe("preflight");
		expect(result.plan.missingDependencies).toEqual([
			jasmine.objectContaining({title: MISSING_DEPENDENCY,requestedBy: THEME_NEW})
		]);
		expect(wiki.getShadowSource(OLD_MARKER)).toBe(THEME_OLD);
		expect(wiki.isShadowTiddler(NEW_MARKER)).toBe(false);
		expect(wiki.getTiddlerText("$:/theme")).toBe(THEME_OLD);
		expect(switcher.activeRootTitle).toBe(THEME_OLD);
	});

	it("preserves real user override entries through a successful theme activation",function() {
		const instance = createInstance("Overrides");
		instance.wiki.addTiddler({title: "$:/theme",text: THEME_NEW});
		const result = instance.switcher.switchPlugins();

		expect(result.ok).toBe(true);
		// The user's real tiddler wins over the newly registered shared shadow.
		expect(instance.wiki.tiddlerExists(SHARED_BRAND)).toBe(true);
		expect(instance.wiki.getTiddlerText(SHARED_BRAND)).toBe("Overrides-USER-BRAND-OVERRIDE");
		expect(instance.wiki.getShadowSource(SHARED_BRAND)).toBe(THEME_NEW);
		expect(result.preservedOverrides).toContain(jasmine.objectContaining({
			title: SHARED_BRAND,
			sourcePlugin: THEME_NEW
		}));

		// The old-only shadow is gone, but the user's real override remains.
		expect(instance.wiki.isShadowTiddler(OLD_ONLY)).toBe(false);
		expect(instance.wiki.tiddlerExists(OLD_ONLY)).toBe(true);
		expect(instance.wiki.getTiddlerText(OLD_ONLY)).toBe("Overrides-USER-OLD-ONLY-OVERRIDE");
	});

	it("registers a present cross-type dependency closure in the supplied wiki",function() {
		const wiki = new $tw.Wiki();
		const runtimeCss = RUNTIME_DEPENDENCY + "/runtime.css";
		addTheme(wiki,THEME_OLD,"1.0.0","CrossDep-OLD");
		addTheme(wiki,THEME_NEW,"2.0.0","CrossDep-NEW",{dependents: RUNTIME_DEPENDENCY});
		wiki.addTiddler({
			title: RUNTIME_DEPENDENCY,
			type: "application/json",
			"plugin-type": "plugin",
			version: "1.0.0",
			text: JSON.stringify({tiddlers: {
				[runtimeCss]: {
					title: runtimeCss,
					type: "text/css",
					tags: ["$:/tags/Stylesheet"],
					text: "cross-type-runtime-css"
				}
			}})
		});
		wiki.readPluginInfo([RUNTIME_DEPENDENCY]);
		wiki.addTiddler({title: "$:/theme",text: THEME_OLD});
		const switcher = new $tw.PluginSwitcher({
			wiki: wiki,
			pluginType: "theme",
			controllerTitle: "$:/theme",
			defaultPlugins: [THEME_OLD]
		});

		wiki.addTiddler({title: "$:/theme",text: THEME_NEW});
		const result = switcher.switchPlugins();

		expect(result.ok).toBe(true);
		expect(result.stage).toBeUndefined();
		expect(result.plugins).toContain(RUNTIME_DEPENDENCY);
		expect(wiki.getShadowSource(NEW_MARKER)).toBe(THEME_NEW);
		expect(wiki.getShadowSource(OLD_MARKER)).toBeFalsy();
		expect(wiki.getShadowSource(runtimeCss)).toBe(RUNTIME_DEPENDENCY);
		expect(wiki.getTiddlerText(runtimeCss)).toBe("cross-type-runtime-css");
		expect(switcher.activeRootTitle).toBe(THEME_NEW);
		expect(switcher.activePlugins).toContain(RUNTIME_DEPENDENCY);
	});

	it("rolls back to the previous theme when activation verification fails",function() {
		const instance = createInstance("ActivationRollback");
		// Force the post-registration shadow check to fail even though dependency
		// preflight and package availability succeeded.
		instance.switcher.markerTitles = ["$:/test/activation-check-missing"];
		instance.wiki.addTiddler({title: "$:/theme",text: THEME_NEW});

		const result = instance.switcher.switchPlugins();

		expect(result.ok).toBe(false);
		expect(result.stage).toBe("activation");
		expect(result.activation.ok).toBe(false);
		expect(instance.wiki.getShadowSource(OLD_MARKER)).toBe(THEME_OLD);
		expect(instance.wiki.isShadowTiddler(NEW_MARKER)).toBe(false);
		expect(instance.wiki.getTiddlerText("$:/theme")).toBe(THEME_OLD);
		expect(instance.switcher.activeRootTitle).toBe(THEME_OLD);
		expect(instance.switcher.activePlugins).toEqual([THEME_OLD]);
	});
});

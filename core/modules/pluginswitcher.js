/*\
title: $:/core/modules/pluginswitcher.js
type: application/javascript
module-type: global

Manages switching plugins for themes and languages.

The switcher is scoped to the wiki passed in `options.wiki`. It performs a
dependency preflight before changing registered shadows and verifies the
activation result. A failed preview/activation restores the previous
controller value and previous plugin registration instead of leaving a
half-activated theme.

\*/

"use strict";

var UpgradePreview = require("$:/core/modules/upgrade-preview.js").UpgradePreview;

/*
options:
wiki: wiki store to be used
pluginType: type of plugin to be switched
controllerTitle: title of tiddler used to control switching of this resource
defaultPlugins: array of default plugins to be used if nominated plugin isn't found
markerTitles: optional shadow titles that must resolve to the selected root theme
onSwitch: callback when plugin is switched (single parameter is array of plugin titles)
onRejected: callback when a switch is rejected or activation fails
*/
function PluginSwitcher(options) {
	this.wiki = options.wiki;
	this.pluginType = options.pluginType;
	this.controllerTitle = options.controllerTitle;
	this.defaultPlugins = options.defaultPlugins || [];
	this.markerTitles = options.markerTitles || [];
	this.onSwitch = options.onSwitch;
	this.onRejected = options.onRejected;
	this.activePlugins = [];
	this.activeRootTitle = null;
	this.lastControllerText = this.wiki.getTiddlerText(this.controllerTitle,"") || "";
	// Switch to the current plugin
	this.switchPlugins();
	// Listen for changes to the selected plugin
	var self = this;
	this.wiki.addEventListener("change",function(changes) {
		if($tw.utils.hop(changes,self.controllerTitle)) {
			self.switchPlugins();
		}
	});
}

PluginSwitcher.prototype.getRequestedTitle = function() {
	return this.wiki.getTiddlerText(this.controllerTitle,"") || "";
};

/*
Resolve the title that should be activated, applying the configured defaults
when the controller is empty or points to a missing plugin.
*/
PluginSwitcher.prototype.resolveRootTitle = function(requestedTitle) {
	var requested = requestedTitle !== undefined ? requestedTitle : this.getRequestedTitle();
	var selectedPluginTitle = requested;
	var index = 0;
	while(!this.wiki.getTiddler(selectedPluginTitle) && index < this.defaultPlugins.length) {
		selectedPluginTitle = this.defaultPlugins[index++];
	}
	return {
		requestedTitle: requested,
		rootTitle: selectedPluginTitle,
		fellBack: selectedPluginTitle !== requested
	};
};

/*
Build a side-effect-free preview for a requested theme/language.
*/
PluginSwitcher.prototype.preview = function(requestedTitle) {
	var resolved = this.resolveRootTitle(requestedTitle);
	var plan = UpgradePreview.planThemeSwitch(this.wiki,resolved.rootTitle,{
		pluginType: this.pluginType,
		markerTitles: this.markerTitles
	});
	plan.requestedTitle = resolved.requestedTitle;
	plan.fellBack = resolved.fellBack;
	return plan;
};

/*
Restore the controller tiddler to the value of the last successfully accepted
selection. The resulting change event re-runs the switcher and restores the
previously active theme/language.
*/
PluginSwitcher.prototype.restoreController = function(requestedTitle) {
	var previous = this.lastControllerText || "";
	var current = this.getRequestedTitle();
	if(current === previous) {
		return false;
	}
	if(previous === "") {
		if(this.wiki.tiddlerExists(this.controllerTitle)) {
			this.wiki.deleteTiddler(this.controllerTitle);
		}
	} else {
		this.wiki.addTiddler(new $tw.Tiddler({
			title: this.controllerTitle,
			text: previous
		}));
	}
	return true;
};

PluginSwitcher.prototype.notifyRejection = function(result) {
	if(this.onRejected) {
		try {
			this.onRejected(result);
		} catch(error) {
			// A rejection observer must not prevent the rollback from completing.
			if($tw.utils.error) {
				$tw.utils.error(error);
			} else {
				console.error(error);
			}
		}
	}
};

/*
Register the complete resolved closure. The switcher owns plugins of its
configured type (for example themes), while dependencies may be ordinary
plugins that supply runtime styles or modules. Registration accepts a null
type so those dependency packages are unpacked in the same wiki instance.
*/
PluginSwitcher.prototype.registerClosurePlugins = function(plugins) {
	var self = this,
		managedPlugins = [],
		dependencyPlugins = [],
		registeredTitles = [];

	$tw.utils.each(plugins || [],function(title) {
		var tiddler = self.wiki.getTiddler(title);
		var pluginType = tiddler && tiddler.fields["plugin-type"];
		if(pluginType === self.pluginType) {
			managedPlugins.push(title);
		} else if(pluginType) {
			dependencyPlugins.push(title);
		}
	});

	// The managed type is replaced as a group. Other plugin types are only
	// ensured to be present in the closure; unrelated registered plugins
	// are left untouched.
	this.wiki.unregisterPluginTiddlers(this.pluginType);
	registeredTitles = registeredTitles.concat(
		this.wiki.registerPluginTiddlers(this.pluginType,managedPlugins)
	);
	registeredTitles = registeredTitles.concat(
		this.wiki.registerPluginTiddlers(null,dependencyPlugins)
	);
	return registeredTitles;
};

/*
Restore the last accepted closure after an activation verification failure.
Titles that were already registered before the failed attempt are restored
even if they were not part of the previous switcher closure.
*/
PluginSwitcher.prototype.rollbackActivation = function(failedPlugins,previousPlugins,wasRegistered) {
	var self = this;
	this.wiki.readPluginInfo(previousPlugins);
	this.wiki.unregisterPluginTiddlers(null,failedPlugins);
	this.wiki.registerPluginTiddlers(null,previousPlugins);
	$tw.utils.each(failedPlugins,function(title) {
		if(wasRegistered[title] && previousPlugins.indexOf(title) === -1) {
			self.wiki.registerPluginTiddlers(null,[title]);
		}
	});
	this.wiki.unpackPluginTiddlers();
};

PluginSwitcher.prototype.switchPlugins = function() {
	var requestedTitle = this.getRequestedTitle(),
		resolved = this.resolveRootTitle(requestedTitle),
		selectedPluginTitle = resolved.rootTitle,
		plan = UpgradePreview.planThemeSwitch(this.wiki,selectedPluginTitle,{
			pluginType: this.pluginType,
			markerTitles: this.markerTitles
		});

	// Dependency preflight: do not unregister the working theme if the requested
	// closure is incomplete or contains a non-plugin title.
	if(!plan.ok) {
		var rejectedResult = {
			ok: false,
			stage: "preflight",
			requestedTitle: requestedTitle,
			rootTitle: selectedPluginTitle,
			plan: plan,
			activePlugins: this.activePlugins.slice()
		};
		this.restoreController(requestedTitle);
		this.notifyRejection(rejectedResult);
		return rejectedResult;
	}

	var plugins = plan.plugins,
		previousPlugins = this.activePlugins.slice(),
		wasRegistered = Object.create(null);
	$tw.utils.each(this.wiki.getRegisteredPluginTitles(),function(title) {
		wasRegistered[title] = true;
	});
	// Read the plugin info before deriving activation markers/results.
	this.wiki.readPluginInfo(plugins);
	var markerTitles = this.markerTitles;
	if(typeof markerTitles === "function") {
		markerTitles = markerTitles(selectedPluginTitle,plugins,plan) || [];
	} else if(!markerTitles || markerTitles.length === 0) {
		var rootInfo = this.wiki.getPluginInfo(selectedPluginTitle);
		markerTitles = [];
		if(rootInfo && rootInfo.tiddlers) {
			$tw.utils.each(rootInfo.tiddlers,function(constituent,title) {
				if(constituent && (constituent["activation-marker"] === "yes" || /\/activation-marker$/.test(title))) {
					markerTitles.push(title);
				}
			});
		}
	}

	// Register the selected resource and its full dependency closure in THIS
	// wiki instance, then unpack all of their shadow tiddlers.
	var registeredTitles = this.registerClosurePlugins(plugins);
	this.wiki.unpackPluginTiddlers();

	var activation = UpgradePreview.verifyActivation(this.wiki,selectedPluginTitle,plugins,{
		markerTitles: markerTitles,
		registeredTitles: this.wiki.getRegisteredPluginTitles(),
		expectedRegisteredTitles: plugins
	});

	// Activation result check: roll the registration back to the last working set
	// rather than leaving new shadow entries partially exposed.
	if(!activation.ok) {
		this.rollbackActivation(plugins,previousPlugins,wasRegistered);
		var activationFailure = {
			ok: false,
			stage: "activation",
			requestedTitle: requestedTitle,
			rootTitle: selectedPluginTitle,
			plan: plan,
			activation: activation,
			activePlugins: previousPlugins
		};
		this.restoreController(requestedTitle);
		this.notifyRejection(activationFailure);
		return activationFailure;
	}

	this.activePlugins = plugins.slice();
	this.activeRootTitle = selectedPluginTitle;
	this.lastControllerText = requestedTitle;

	// Call the switch handler
	if(this.onSwitch) {
		this.onSwitch(plugins,activation);
	}

	return {
		ok: true,
		requestedTitle: requestedTitle,
		rootTitle: selectedPluginTitle,
		plugins: plugins,
		registeredTitles: registeredTitles,
		activation: activation,
		preservedOverrides: plan.preservedOverrides
	};
};

exports.PluginSwitcher = PluginSwitcher;

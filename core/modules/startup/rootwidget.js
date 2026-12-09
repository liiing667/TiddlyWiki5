/*\
title: $:/core/modules/startup/rootwidget.js
type: application/javascript
module-type: startup

Setup the root widget and the core root widget handlers

\*/

"use strict";

// Export name and synchronous status
exports.name = "rootwidget";
exports.platforms = ["browser"];
exports.after = ["startup"];
exports.before = ["story"];
exports.synchronous = true;

exports.startup = function() {
	// Install the HTTP client event handler
	$tw.httpClient = new $tw.utils.HttpClient();
	var getPropertiesWithPrefix = function(properties,prefix) {
		var result = Object.create(null);
		$tw.utils.each(properties,function(value,name) {
			if(name.indexOf(prefix) === 0) {
				result[name.substring(prefix.length)] = properties[name];
			}
		});
		return result;
	};
	$tw.rootWidget.addEventListener("tm-http-request",function(event) {
		var params = event.paramObject || {};
		$tw.httpClient.initiateHttpRequest({
			wiki: event.widget.wiki,
			url: params.url,
			method: params.method,
			body: params.body,
			binary: params.binary,
			useDefaultHeaders: params.useDefaultHeaders,
			oncompletion: params.oncompletion,
			onprogress: params.onprogress,
			bindStatus: params["bind-status"],
			bindProgress: params["bind-progress"],
			variables: getPropertiesWithPrefix(params,"var-"),
			headers: getPropertiesWithPrefix(params,"header-"),
			passwordHeaders: getPropertiesWithPrefix(params,"password-header-"),
			queryStrings: getPropertiesWithPrefix(params,"query-"),
			passwordQueryStrings: getPropertiesWithPrefix(params,"password-query-"),
			basicAuthUsername: params["basic-auth-username"],
			basicAuthUsernameFromStore: params["basic-auth-username-from-store"],
			basicAuthPassword: params["basic-auth-password"],
			basicAuthPasswordFromStore: params["basic-auth-password-from-store"],
			bearerAuthToken: params["bearer-auth-token"],
			bearerAuthTokenFromStore: params["bearer-auth-token-from-store"]
		});
	});
	$tw.rootWidget.addEventListener("tm-http-cancel-all-requests",function(event) {
		$tw.httpClient.cancelAllHttpRequests();
	});
	// Install the modal message mechanism
	$tw.modal = new $tw.utils.Modal($tw.wiki);
	$tw.rootWidget.addEventListener("tm-modal",function(event) {
		$tw.modal.display(event.param,{variables: event.paramObject, event: event});
	});
	$tw.rootWidget.addEventListener("tm-show-switcher",function(event) {
		$tw.modal.display("$:/core/ui/SwitcherModal",{variables: event.paramObject, event: event});
	});
	// Install the notification  mechanism
	$tw.notifier = new $tw.utils.Notifier($tw.wiki);
	$tw.rootWidget.addEventListener("tm-notify",function(event) {
		$tw.notifier.display(event.param,{variables: event.paramObject});
	});
	// Install the copy-to-clipboard  mechanism
	$tw.rootWidget.addEventListener("tm-copy-to-clipboard",function(event) {
		$tw.utils.copyToClipboard(event.param,{
			successNotification: event.paramObject && event.paramObject.successNotification,
			failureNotification: event.paramObject && event.paramObject.failureNotification
		});
	});
	// Install the tm-focus-selector message
	$tw.rootWidget.addEventListener("tm-focus-selector",function(event) {
		var selector = event.param || "",
			element,
			baseElement = event.event && event.event.target ? event.event.target.ownerDocument : document;
		element = $tw.utils.querySelectorSafe(selector,baseElement);
		if(element && element.focus) {
			element.focus(event.paramObject);
		}
	});
	// Install the tm-rename-tiddler and tm-relink-tiddler messages
	var makeRenameHandler = function(method) {
		return function(event) {
			var options = {},
				paramObject = event.paramObject || {},
				from = paramObject.from || event.tiddlerTitle,
				to = paramObject.to;
			options.dontRenameInTags = (paramObject.renameInTags === "false" || paramObject.renameInTags === "no") ? true : false;
			options.dontRenameInLists = (paramObject.renameInLists === "false" || paramObject.renameInLists === "no") ? true : false;
			$tw.wiki[method](from,to,options);
		};
	};
	$tw.rootWidget.addEventListener("tm-rename-tiddler",makeRenameHandler("renameTiddler"));
	$tw.rootWidget.addEventListener("tm-relink-tiddler",makeRenameHandler("relinkTiddler"));
	// Whole-group rename with a preview that can be confirmed or cancelled.
	// The preview is pure wikitext so it can be inspected, saved or tested
	// without applying the rename.
	var RENAME_RENAMES_TITLE = "$:/temp/rename/renames",
		RENAME_PLAN_TITLE = "$:/temp/rename/plan",
		RENAME_PREVIEW_TITLE = "$:/temp/rename/preview",
		RENAME_STATUS_TITLE = "$:/temp/rename/status";
	var formatRenamePlan = function(plan) {
		var lines = ["!! Rename preview"];
		if(plan.conflicts.length > 0) {
			lines.push("");
			lines.push("!!! Conflicts");
			$tw.utils.each(plan.conflicts,function(conflict) {
				lines.push("* '''" + conflict.type + "''': " + conflict.message);
			});
			lines.push("");
			lines.push("''The original tiddlers will not be changed until every conflict is resolved.''");
		}
		if(plan.renames.length > 0) {
			lines.push("");
			lines.push("!!! Renames");
			$tw.utils.each(plan.renames,function(rename) {
				lines.push("* [[" + rename.from + "]] &#8594; [[" + rename.to + "]] ('" +
					(rename.isSwap ? "swap/cycle" : "rename") + "')");
			});
		}
		if(plan.changes.length > 0) {
			lines.push("");
			lines.push("!!! References to update");
			$tw.utils.each(plan.changes,function(change) {
				var details = change.details || [],
					kinds = [];
				$tw.utils.each(details,function(detail) {
					var kind = detail.kind || change.field;
					if(kinds.indexOf(kind) === -1) {
						kinds.push(kind);
					}
				});
				lines.push("* [[" + change.title + "]]: ''" + change.field + "'' (" +
					details.length + " reference" + (details.length === 1 ? "" : "s") +
					(kinds.length ? ": " + kinds.join(", ") : "") + ")");
			});
		}
		if(plan.renames.length === 0 && plan.changes.length === 0 && plan.conflicts.length === 0) {
			lines.push("");
			lines.push("No changes.");
		}
		lines.push("");
		lines.push("''Plan status:'' " + (plan.ok ? "ready to publish" : "blocked by conflicts"));
		return lines.join("\n");
	};
	var storeRenamePreview = function(renames,plan) {
		$tw.wiki.addTiddler({
			title: RENAME_RENAMES_TITLE,
			text: JSON.stringify(renames)
		});
		$tw.wiki.addTiddler({
			title: RENAME_PLAN_TITLE,
			text: JSON.stringify(plan)
		});
		$tw.wiki.addTiddler({
			title: RENAME_PREVIEW_TITLE,
			text: formatRenamePlan(plan)
		});
		$tw.wiki.addTiddler({
			title: RENAME_STATUS_TITLE,
			text: "preview"
		});
	};
	var closeRenameModal = function(event) {
		if(event && event.widget && event.widget.dispatchEvent) {
			event.widget.dispatchEvent({type: "tm-close-tiddler"});
		}
	};
	$tw.rootWidget.addEventListener("tm-rename-tiddlers",function(event) {
		var params = event.paramObject || {},
			renames = params.renames || params.mapping || params.rename || params.plan || event.param || "[]";
		if(typeof renames === "string") {
			renames = $tw.utils.parseJSONSafe(renames,[]);
		}
		var options = {};
		options.dontRenameInTags = (params.renameInTags === "false" || params.renameInTags === "no") ? true : false;
		options.dontRenameInLists = (params.renameInLists === "false" || params.renameInLists === "no") ? true : false;
		options.dontRenameInFields = (params.renameInFields === "false" || params.renameInFields === "no") ? true : false;
		options.dontRenameInText = (params.renameInText === "false" || params.renameInText === "no") ? true : false;
		var plan = $tw.wiki.planRenameTiddlers(renames,options);
		storeRenamePreview(renames,plan);
		$tw.modal.display("$:/core/ui/Modals/RenameTiddlers",{
			variables: event.paramObject,
			event: event
		});
	});
	$tw.rootWidget.addEventListener("tm-rename-confirm",function(event) {
		var renames = $tw.utils.parseJSONSafe($tw.wiki.getTiddlerText(RENAME_RENAMES_TITLE,"[]"),[]),
			plan = $tw.wiki.planRenameTiddlers(renames);
		if(!plan.ok) {
			storeRenamePreview(renames,plan);
			$tw.wiki.addTiddler({
				title: RENAME_STATUS_TITLE,
				text: "failed"
			});
			closeRenameModal(event);
			return false;
		}
		var result = $tw.wiki.applyRenamePlan(plan);
		storeRenamePreview(renames,plan);
		$tw.wiki.addTiddler({
			title: RENAME_STATUS_TITLE,
			text: result.ok ? "published" : "failed"
		});
		if(result.ok) {
			$tw.rootWidget.dispatchEvent({type: "tm-auto-save-wiki"});
		}
		closeRenameModal(event);
		return false;
	});
	$tw.rootWidget.addEventListener("tm-rename-cancel",function(event) {
		$tw.wiki.addTiddler({
			title: RENAME_STATUS_TITLE,
			text: "cancelled"
		});
		closeRenameModal(event);
		return false;
	});
	// Install the scroller
	$tw.pageScroller = new $tw.utils.PageScroller();
	$tw.rootWidget.addEventListener("tm-scroll",function(event) {
		$tw.pageScroller.handleEvent(event);
	});
	var fullscreen = $tw.utils.getFullScreenApis();
	if(fullscreen) {
		$tw.rootWidget.addEventListener("tm-full-screen",function(event) {
			var fullScreenDocument = event.event ? event.event.target.ownerDocument : document;
			if(event.param === "enter") {
				fullScreenDocument.documentElement[fullscreen._requestFullscreen](Element.ALLOW_KEYBOARD_INPUT);
			} else if(event.param === "exit") {
				fullScreenDocument[fullscreen._exitFullscreen]();
			} else {
				if(fullScreenDocument[fullscreen._fullscreenElement]) {
					fullScreenDocument[fullscreen._exitFullscreen]();
				} else {
					fullScreenDocument.documentElement[fullscreen._requestFullscreen](Element.ALLOW_KEYBOARD_INPUT);
				}
			}
		});
	}
};

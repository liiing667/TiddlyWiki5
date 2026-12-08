/*\
title: $:/core/modules/startup/theme-upgrade-preview.js
type: application/javascript
module-type: startup
platforms: ["browser"]
after: ["rootwidget","startup"]
synchronous: true

Browser message controller for the trusted theme upgrade preview modal.
It connects the modal's package selection to PluginSwitcher's dependency
preflight and activation result, and records a human-readable report in a
temp state tiddler. Cancellation never changes `$:/theme`.

\*/

"use strict";

var STATE_TITLE = "$:/temp/ThemeUpgradePreview/State";

function titleList(items) {
	return (items || []).map(function(item) {
		return typeof item === "string" ? item : item.title;
	}).filter(Boolean).join(", ");
}

function writeState(fields) {
	var existing = $tw.wiki.getTiddler(STATE_TITLE);
	$tw.wiki.addTiddler(new $tw.Tiddler(
		existing,
		{title: STATE_TITLE,type: "text/vnd.tiddlywiki"},
		fields,
		$tw.wiki.getModificationFields()
	));
}

function describePlan(plan) {
	var lines = [
		"目标主题：" + plan.rootTitle,
		"依赖闭包：" + (plan.plugins.join(" → ") || "(空)")
	];
	if(plan.missingDependencies && plan.missingDependencies.length) {
		lines.push("缺少依赖：" + titleList(plan.missingDependencies));
	}
	if(plan.invalidPlugins && plan.invalidPlugins.length) {
		lines.push("无效插件：" + titleList(plan.invalidPlugins));
	}
	if(plan.preservedOverrides && plan.preservedOverrides.length) {
		lines.push("保留用户覆盖条目：" + titleList(plan.preservedOverrides.map(function(item) {
			return item.title;
		})));
	}
	lines.push(plan.ok ? "预检通过：依赖完整，可以确认激活。" : "预检未通过：已拒绝切换，原主题继续展示。");
	return lines.join("\n");
}

function describeActivation(result) {
	var lines = [
		"已激活：" + result.rootTitle,
		"激活闭包：" + result.plugins.join(" → "),
		"影子校验：" + (result.activation && result.activation.ok ? "通过" : "失败")
	];
	if(result.preservedOverrides && result.preservedOverrides.length) {
		lines.push("保留用户覆盖条目：" + titleList(result.preservedOverrides.map(function(item) {
			return item.title;
		})));
	}
	return lines.join("\n");
}

function getSelectedTarget(paramObject,event) {
	var target = paramObject.target || paramObject.title || (event && event.param) || "";
	if(target) {
		return target;
	}
	var stateTiddler = $tw.wiki.getTiddler(STATE_TITLE);
	return stateTiddler ? stateTiddler.getFieldString("selected") : "";
}

exports.name = "theme-upgrade-preview";

exports.startup = function() {
	$tw.rootWidget.addEventListener("tm-theme-upgrade-preview",function(event) {
		var paramObject = event.paramObject || {},
			action = paramObject.action || "plan",
			target = getSelectedTarget(paramObject,event),
			manager = $tw.themeManager;

		if(action === "cancel") {
			writeState({
				stage: "cancelled",
				ok: "yes",
				selected: target || "",
				summary: "预览已取消：没有修改 $:/theme 或已注册影子，继续使用原主题。"
			});
			return;
		}

		if(!manager || !manager.preview) {
			writeState({
				stage: "error",
				ok: "no",
				selected: target || "",
				summary: "主题管理器尚未就绪，无法执行升级预检。"
			});
			return;
		}

		if(!target) {
			writeState({
				stage: "error",
				ok: "no",
				selected: "",
				summary: "请先选择一个目标主题。"
			});
			return;
		}

		var plan = manager.preview(target);
		if(action === "plan") {
			writeState({
				stage: plan.ok ? "planned" : "rejected",
				ok: plan.ok ? "yes" : "no",
				selected: target,
				summary: describePlan(plan)
			});
			return;
		}

		if(action === "activate") {
			if(!plan.ok) {
				writeState({
					stage: "rejected",
					ok: "no",
					selected: target,
					summary: describePlan(plan)
				});
				return;
			}
			// The controller change is the same state write performed by the
			// ordinary theme chooser; switchPlugins() performs the atomic check.
			$tw.wiki.addTiddler(new $tw.Tiddler({title: "$:/theme",text: target}));
			var result = manager.switchPlugins();
			if(result.ok) {
				writeState({
					stage: "activated",
					ok: "yes",
					selected: target,
					summary: describeActivation(result)
				});
			} else {
				writeState({
					stage: "rejected",
					ok: "no",
					selected: target,
					summary: (result.plan ? describePlan(result.plan) : "激活失败，已回滚到原主题。") +
						"\n激活结果：" + (result.activation && result.activation.failures ?
						result.activation.failures.map(function(failure) {return failure.name;}).join(", ") : "预检失败")
				});
			}
		}
	});
};

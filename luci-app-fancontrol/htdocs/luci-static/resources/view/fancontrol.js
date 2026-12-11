'use strict';
'require dom';
'require form';
'require fs';
'require poll';
'require rpc';
'require uci';
'require view';

const callServiceList = rpc.declare({
	object: 'service',
	method: 'list',
	params: [ 'name' ],
	expect: { '': {} }
});

const HISTORY_WINDOW_MS = 2 * 60 * 1000;
const TIME_GRID_INTERVAL_MS = 10 * 1000;
const TIME_LABEL_INTERVAL_MS = 30 * 1000;
const VALUE_GRID_DIVISIONS = 4;

function serviceRunning(result) {
	const instances = result?.fancontrol?.instances || {};

	return Object.keys(instances).some(function(name) {
		return instances[name].running === true;
	});
}

function parseStatus(text) {
	const status = {};

	String(text || '').split(/\n/).forEach(function(line) {
		const separator = line.indexOf('=');

		if (separator > 0)
			status[line.substring(0, separator)] = line.substring(separator + 1);
	});

	return status;
}

function validStatusNumber(value) {
	const number = Number(value);

	return Number.isFinite(number) && number >= 0 ? number : null;
}

function appendHistory(history, running, status) {
	const now = Date.now();
	const temperature = validStatusNumber(status.temperature_mc);
	const pwm = validStatusNumber(status.pwm);
	const rpm = validStatusNumber(status.rpm);

	history.push({
		time: now,
		temperature: running && temperature != null ? temperature / 1000 : null,
		pwm: running && pwm != null ? pwm * 100 / 255 : null,
		rpm: running ? rpm : null
	});

	while (history.length && history[0].time < now - HISTORY_WINDOW_MS)
		history.shift();
}

function chartScale(history, key, minimumMax, step) {
	let maximum = minimumMax;

	history.forEach(function(sample) {
		if (sample[key] != null)
			maximum = Math.max(maximum, sample[key]);
	});

	return Math.ceil(maximum / step) * step;
}

function drawChart(canvas, history, key, options) {
	const style = window.getComputedStyle(canvas);
	const width = Math.max(canvas.clientWidth, 1);
	const height = Math.max(canvas.clientHeight, 1);
	const ratio = Math.min(window.devicePixelRatio || 1, 2);
	const context = canvas.getContext('2d');
	const padding = { left: 28, right: 5, top: 6, bottom: 14 };
	const plotWidth = Math.max(width - padding.left - padding.right, 1);
	const plotHeight = Math.max(height - padding.top - padding.bottom, 1);
	const plotBottom = padding.top + plotHeight;
	const now = history.length ? history[history.length - 1].time : Date.now();
	const start = now - HISTORY_WINDOW_MS;
	const maximum = chartScale(history, key, options.minimumMax, options.step);
	const lineColor = style.getPropertyValue('--fancontrol-chart-line').trim() || '#1976d2';
	const fillColor = style.getPropertyValue('--fancontrol-chart-fill').trim() || 'rgba(25, 118, 210, .2)';
	const labelColor = style.color || '#666';
	const gridColor = 'rgba(127, 127, 127, .2)';
	let segment = [];

	canvas.width = Math.round(width * ratio);
	canvas.height = Math.round(height * ratio);
	context.setTransform(ratio, 0, 0, ratio, 0, 0);
	context.clearRect(0, 0, width, height);

	context.strokeStyle = gridColor;
	context.lineWidth = 1;
	context.beginPath();
	for (let elapsed = 0; elapsed <= HISTORY_WINDOW_MS; elapsed += TIME_GRID_INTERVAL_MS) {
		const x = padding.left + plotWidth * elapsed / HISTORY_WINDOW_MS;

		context.moveTo(x, padding.top);
		context.lineTo(x, plotBottom);
	}
	for (let division = 0; division <= VALUE_GRID_DIVISIONS; division++) {
		const y = padding.top + plotHeight * division / VALUE_GRID_DIVISIONS;

		context.moveTo(padding.left, y);
		context.lineTo(padding.left + plotWidth, y);
	}
	context.stroke();

	context.fillStyle = labelColor;
	context.font = '9px sans-serif';
	context.textAlign = 'right';
	context.textBaseline = 'top';
	context.fillText(options.format(maximum), padding.left - 4, padding.top - 1);
	context.textBaseline = 'bottom';
	context.fillText(options.format(0), padding.left - 4, plotBottom + 1);
	context.textBaseline = 'middle';
	context.fillText(options.format(maximum / 2), padding.left - 4,
		padding.top + plotHeight / 2);

	context.textBaseline = 'bottom';
	for (let elapsed = 0; elapsed <= HISTORY_WINDOW_MS; elapsed += TIME_LABEL_INTERVAL_MS) {
		const x = padding.left + plotWidth * elapsed / HISTORY_WINDOW_MS;
		const remaining = (HISTORY_WINDOW_MS - elapsed) / 1000;

		context.textAlign = elapsed === 0 ? 'left' :
			elapsed === HISTORY_WINDOW_MS ? 'right' : 'center';
		context.fillText(remaining ? '-%ds'.format(remaining) : '0', x, height);
	}

	function point(sample) {
		return {
			x: padding.left + (sample.time - start) / HISTORY_WINDOW_MS * plotWidth,
			y: plotBottom - sample[key] / maximum * plotHeight
		};
	}

	function drawSegment() {
		if (!segment.length)
			return;

		if (segment.length > 1) {
			context.beginPath();
			context.moveTo(segment[0].x, plotBottom);
			segment.forEach(function(item) { context.lineTo(item.x, item.y); });
			context.lineTo(segment[segment.length - 1].x, plotBottom);
			context.closePath();
			context.fillStyle = fillColor;
			context.fill();

			context.beginPath();
			segment.forEach(function(item, index) {
				if (index)
					context.lineTo(item.x, item.y);
				else
					context.moveTo(item.x, item.y);
			});
			context.strokeStyle = lineColor;
			context.lineWidth = 1.5;
			context.lineJoin = 'round';
			context.stroke();
		} else {
			context.beginPath();
			context.arc(segment[0].x, segment[0].y, 2, 0, Math.PI * 2);
			context.fillStyle = lineColor;
			context.fill();
		}

		segment = [];
	}

	history.forEach(function(sample) {
		if (sample[key] == null) {
			drawSegment();
			return;
		}

		segment.push(point(sample));
	});
	drawSegment();
}

function statusMetric(title, value, unit, chartClass) {
	const canvas = E('canvas', {
		'class': 'fancontrol-chart fancontrol-chart-%s'.format(chartClass),
		'role': 'img',
		'aria-label': title
	});
	const children = [
		E('span', { 'class': 'fancontrol-metric-label' }, title),
		E('div', { 'class': 'fancontrol-metric-reading' }, [
			E('span', { 'class': 'fancontrol-metric-value' }, value),
			unit ? E('span', { 'class': 'fancontrol-metric-unit' }, unit) : ''
		]),
		E('div', { 'class': 'fancontrol-chart-wrap' }, canvas)
	];

	return {
		node: E('div', { 'class': 'fancontrol-metric' }, children),
		canvas: canvas
	};
}

function statusDetail(title, value) {
	return E('div', { 'class': 'fancontrol-detail' }, [
		E('span', { 'class': 'fancontrol-detail-label' }, title),
		E('span', { 'class': 'fancontrol-detail-value' }, value)
	]);
}

function renderStatus(node, running, status, history) {
	const temp = Number(status.temperature_mc);
	const pwm = Number(status.pwm);
	const rpm = Number(status.rpm);
	const tempValid = Number.isFinite(temp) && temp >= 0;
	const pwmValid = Number.isFinite(pwm) && pwm >= 0;
	const rpmValid = Number.isFinite(rpm) && rpm >= 0;
	const pwmPercent = pwmValid ? Math.round(pwm * 100 / 255) : null;
	const fault = status.error
		? E('span', { 'class': 'label warning' }, status.error)
		: E('span', { 'class': 'fancontrol-ok' }, _('None'));
	const temperatureMetric = statusMetric(_('Temperature'),
		tempValid ? '%.1f'.format(temp / 1000) : '-', tempValid ? '°C' : '', 'temperature');
	const pwmMetric = statusMetric(_('PWM output'), pwmValid ? String(pwm) : '-',
		pwmValid ? '/ 255 · %d%%'.format(pwmPercent) : '', 'pwm');
	const rpmMetric = statusMetric(_('Fan speed'), rpmValid ? String(rpm) : '-',
		rpmValid ? 'RPM' : '', 'rpm');

	dom.content(node, E('div', { 'class': 'fancontrol-status' }, [
		E('div', { 'class': 'fancontrol-status-head' }, [
			E('span', { 'class': 'fancontrol-status-title' }, _('Runtime Status')),
			E('span', { 'class': running ? 'label success' : 'label warning' },
				running ? _('Running') : _('Stopped'))
		]),
		E('div', { 'class': 'fancontrol-metrics' }, [
			temperatureMetric.node,
			pwmMetric.node,
			rpmMetric.node
		]),
		E('div', { 'class': 'fancontrol-details' }, [
			statusDetail(_('Temperature input'), status.thermal_file || '-'),
			statusDetail(_('PWM device'), status.fan_file || '-'),
			statusDetail(_('Fault'), fault)
		])
	]));

	drawChart(temperatureMetric.canvas, history, 'temperature', {
		minimumMax: 100,
		step: 10,
		format: function(value) { return '%d°'.format(value); }
	});
	drawChart(pwmMetric.canvas, history, 'pwm', {
		minimumMax: 100,
		step: 100,
		format: function(value) { return '%d%%'.format(value); }
	});
	drawChart(rpmMetric.canvas, history, 'rpm', {
		minimumMax: 1000,
		step: 500,
		format: function(value) { return String(value); }
	});
}

function validateAutoPath(sectionId, value) {
	if (value === 'auto' || value?.startsWith('/'))
		return true;

	return _('Enter "auto" or an absolute sysfs path.');
}

return view.extend({
	load() {
		return Promise.all([
			uci.load('fancontrol'),
			L.resolveDefault(fs.list('/sys/class/thermal'), []),
			L.resolveDefault(fs.list('/sys/class/hwmon'), [])
		]).then(function(data) {
			const thermalEntries = data[1] || [];
			const hwmonEntries = data[2] || [];
			const thermalTasks = [];
			const coolingTasks = [];
			const hwmonTasks = [];

			thermalEntries.forEach(function(entry) {
				const dir = '/sys/class/thermal/' + entry.name;
				if (/^thermal_zone\d+$/.test(entry.name)) {
					thermalTasks.push(Promise.all([
						entry.name,
						dir + '/temp',
						L.resolveDefault(fs.trimmed(dir + '/type'), '')
					]));
				} else if (/^cooling_device\d+$/.test(entry.name)) {
					coolingTasks.push(Promise.all([
						entry.name,
						dir,
						L.resolveDefault(fs.trimmed(dir + '/type'), '')
					]));
				}
			});

			hwmonEntries.forEach(function(hw) {
				if (/^hwmon\d+$/.test(hw.name)) {
					const dir = '/sys/class/hwmon/' + hw.name;
					hwmonTasks.push(
						Promise.all([
							hw.name,
							dir,
							L.resolveDefault(fs.trimmed(dir + '/name'), ''),
							L.resolveDefault(fs.list(dir), []),
							L.resolveDefault(fs.trimmed(dir + '/device/model'), '')
						]).then(function(hwData) {
							const files = hwData[3] || [];
							const labelTasks = files
								.filter(function(f) { return /^temp\d+_label$/.test(f.name); })
								.map(function(f) {
									return L.resolveDefault(fs.trimmed(dir + '/' + f.name), '').then(function(val) {
										return [f.name.replace('_label', '_input'), val];
									});
								});

							return Promise.all(labelTasks).then(function(labels) {
								const labelMap = {};
								labels.forEach(function(pair) {
									if (pair[1]) labelMap[pair[0]] = pair[1];
								});
								return [hwData[0], hwData[1], hwData[2], files, labelMap, hwData[4]];
							});
						})
					);
				}
			});

			return Promise.all([
				Promise.all(thermalTasks),
				Promise.all(coolingTasks),
				Promise.all(hwmonTasks)
			]);
		});
	},

	render(data) {
		const thermalZones = (data && data[0]) || [];
		const coolingDevices = (data && data[1]) || [];
		const hwmonDevices = (data && data[2]) || [];

		let storageIndex = 0;

		function friendlySensorName(rawName, sensorLabel, driveModel) {
			if (sensorLabel)
				return sensorLabel; // e.g. "Chassis" from wt69p3/temp1_label

			const lower = (rawName || '').toLowerCase();
			if (lower === 'drivetemp') {
				storageIndex++;
				return driveModel
					? 'Storage %d (%s)'.format(storageIndex, driveModel)
					: 'Storage ' + storageIndex;
			}
			if (lower.indexOf('mdio') !== -1 || lower.indexOf('eth') !== -1 || lower.indexOf('phy') !== -1)
				return _('Ethernet');
			if (lower.indexOf('cpu') !== -1 || lower.indexOf('soc') !== -1 || lower.indexOf('thermal') !== -1)
				return _('CPU');
			if (lower.indexOf('wifi') !== -1 || lower.indexOf('wlan') !== -1 || lower.indexOf('mt76') !== -1 || lower.indexOf('ath') !== -1)
				return _('Wi-Fi');

			return rawName || _('Sensor');
		}

		// Helper to create a dropdown entry: Friendly Name + subtle path hint
		function formatChoice(title, path) {
			return E('span', {}, [
				title + ' ',
				E('small', { 'style': 'opacity: 0.7; font-family: monospace;' }, '(' + path + ')')
			]);
		}

		const tempOptions = [];
		const pwmOptions = [];
		const enableOptions = [];
		const coolingOptions = [];

		// Collect unique thermal zone types first
		const zoneTypes = [];
		thermalZones.forEach(function(tz) {
			const type = tz[2];
			if (type && zoneTypes.indexOf(type) === -1)
				zoneTypes.push(type);
		});

		const seenTitles = {};

		// Thermal zones -> e.g. "CPU (Zone 0)", "Chassis (Zone 1)"
		thermalZones.forEach(function(tz) {
			const zoneId = tz[0], path = tz[1], type = tz[2];
			const num = zoneId.replace('thermal_zone', '');
			const title = (type || '').indexOf('chassis') !== -1
				? _('Chassis')
				: friendlySensorName(type, '');
			seenTitles[title] = true;
			tempOptions.push({
				path: path,
				label: formatChoice('%s (Zone %s)'.format(title, num), path)
			});
		});

		// Unique hwmon device names that actually expose a pwmN output (e.g. "pwmfan")
		const pwmHwmonNames = [];
		hwmonDevices.forEach(function(hw) {
			const devName = hw[2];
			const files = hw[3] || [];
			const hasPwm = files.some(function(f) { return /^pwm\d+$/.test(f.name); });
			if (devName && hasPwm && pwmHwmonNames.indexOf(devName) === -1)
				pwmHwmonNames.push(devName);
		});

		// Cooling devices -> "pwm-fan (Device 0)" + subtle "/sys/class/thermal/cooling_device0"
		coolingDevices.forEach(function(cd) {
			const devId = cd[0], path = cd[1], type = cd[2];
			const num = devId.replace('cooling_device', '');
			const title = type ? '%s (Device %s)'.format(type, num) : 'Cooling Device ' + num;
			coolingOptions.push({ path: path, label: formatChoice(title, path) });
		});

		// Hwmon devices -> skip tempN_input if its device name or friendly title already exists as a thermal_zone
		hwmonDevices.forEach(function(hw) {
			const hwId = hw[0], dir = hw[1], devName = hw[2] || hwId, files = hw[3] || [], labelMap = hw[4] || {}, driveModel = hw[5] || '';
			const isDuplicateZone = zoneTypes.indexOf(devName) !== -1;

			files.forEach(function(f) {
				let match;
				const fullPath = dir + '/' + f.name;
				if ((match = f.name.match(/^temp(\d+)_input$/))) {
					const title = friendlySensorName(devName, labelMap[f.name], driveModel);
					if (isDuplicateZone || seenTitles[title])
						return;

					seenTitles[title] = true;
					tempOptions.push({
						path: fullPath,
						label: formatChoice(title, fullPath)
					});
				} else if ((match = f.name.match(/^pwm(\d+)$/))) {
					pwmOptions.push({
						path: fullPath,
						label: formatChoice('%s — PWM %s'.format(devName, match[1]), fullPath)
					});
				} else if ((match = f.name.match(/^pwm(\d+)_enable$/))) {
					enableOptions.push({
						path: fullPath,
						label: formatChoice('%s — PWM %s Enable'.format(devName, match[1]), fullPath)
					});
				}
			});
		});

		let m, s, o;
		let startTemp, fullTemp, startSpeed, maxSpeed, kickSpeed, kickMs;

		m = new form.Map('fancontrol', _('Fan Control'),
			_('Configure a continuous PWM curve based on device temperature. Automatic hardware detection is suitable for most devices.'));

		s = m.section(form.TypedSection, 'fancontrol', _('Runtime Status'));
		s.anonymous = true;
		s.addremove = false;
		s.render = function() {
			const history = [];
			const node = E('div', { 'class': 'cbi-section fancontrol-runtime' }, [
				E('link', {
					'rel': 'stylesheet',
					'href': L.resource('view/fancontrol.css')
				}),
				E('div', { 'class': 'cbi-section-node' }, _('Collecting data...'))
			]);
			const statusNode = node.lastElementChild;

			poll.add(function() {
				return Promise.all([
					L.resolveDefault(callServiceList('fancontrol'), {}),
					L.resolveDefault(fs.read_direct('/var/run/fancontrol.status'), '')
				]).then(function(result) {
					const running = serviceRunning(result[0]);
					const status = parseStatus(result[1]);

					appendHistory(history, running, status);
					renderStatus(statusNode, running, status, history);
				});
			}, 5);

			return node;
		};

		s = m.section(form.NamedSection, 'settings', 'fancontrol', _('Settings'));
		s.addremove = false;
		s.tab('curve', _('Temperature Curve'),
			_('Controls when the fan starts and how its speed rises with temperature.'));
		s.tab('hardware', _('Hardware'),
			_('Automatic detection works on most devices. Select explicit sysfs entries only when necessary.'));
		s.tab('safety', _('Safety'),
			_('Controls startup assistance and fail-safe behavior. Full-speed safety defaults are recommended.'));

		o = s.taboption('curve', form.Flag, 'enabled', _('Enable'));
		o.default = o.disabled;
		o.rmempty = false;
		o.description = _('Run the controller and apply this temperature curve.');

		startTemp = s.taboption('curve', form.Value, 'start_temp', _('Start temperature'));
		startTemp.default = '45';
		startTemp.datatype = 'range(-40,200)';
		startTemp.rmempty = false;
		startTemp.description = _('The fan remains off below this temperature and starts at the minimum running PWM when it is reached. Unit: °C.');

		fullTemp = s.taboption('curve', form.Value, 'full_speed_temp', _('Full-speed temperature'));
		fullTemp.default = '85';
		fullTemp.datatype = 'range(-39,250)';
		fullTemp.rmempty = false;
		fullTemp.description = _('PWM rises linearly and reaches the configured maximum at this temperature. Unit: °C.');
		fullTemp.validate = function(sectionId, value) {
			if (Number(value) <= Number(startTemp.formvalue(sectionId)))
				return _('Full-speed temperature must be higher than start temperature.');
			return true;
		};

		o = s.taboption('curve', form.Value, 'hysteresis', _('Stop hysteresis'));
		o.default = '3';
		o.datatype = 'range(0,50)';
		o.rmempty = false;
		o.description = _('After starting, the fan stops only after temperature falls this many degrees below the start temperature. This prevents rapid on/off cycling.');

		startSpeed = s.taboption('curve', form.Value, 'start_speed', _('Minimum running PWM'));
		startSpeed.default = '64';
		startSpeed.datatype = 'range(1,255)';
		startSpeed.rmempty = false;
		startSpeed.description = _('Lowest PWM used while the fan is running. Increase it if the fan stalls or cannot maintain rotation. Range: 1–255.');

		maxSpeed = s.taboption('curve', form.Value, 'max_speed', _('Maximum PWM'));
		maxSpeed.default = '255';
		maxSpeed.datatype = 'range(1,255)';
		maxSpeed.rmempty = false;
		maxSpeed.description = _('Highest PWM allowed by the curve. A value of 255 means 100% duty cycle.');
		maxSpeed.validate = function(sectionId, value) {
			if (Number(value) < Number(startSpeed.formvalue(sectionId)))
				return _('Maximum PWM must not be lower than minimum running PWM.');
			return true;
		};

		o = s.taboption('curve', form.Value, 'interval', _('Polling interval'));
		o.default = '5';
		o.datatype = 'range(1,300)';
		o.rmempty = false;
		o.description = _('How often the temperature is read and the PWM output is updated. Unit: seconds.');

		o = s.taboption('hardware', form.Value, 'thermal_file', _('Temperature input'));
		o.default = 'auto';
		o.rmempty = false;
		o.value('auto', _('Automatic (CPU / SoC sensor)'));
		tempOptions.forEach(function(item) {
			o.value(item.path, item.label);
		});
		o.validate = validateAutoPath;
		o.description = _('Use automatic detection or choose a specific thermal sensor (e.g. /sys/class/thermal/thermal_zone0/temp).');

		o = s.taboption('hardware', form.Value, 'thermal_zone', _('Thermal zone type'));
		o.default = 'auto';
		o.rmempty = false;
		o.depends('thermal_file', 'auto');
		o.value('auto', _('auto (Automatic selection)'));
		zoneTypes.forEach(function(type) {
			o.value(type, type);
		});
		o.description = _('Preferred thermal zone type when temperature input is automatic (e.g. cpu_thermal). Leave as "auto" unless several sensors are available.');

		o = s.taboption('hardware', form.Value, 'fan_file', _('PWM output'));
		o.default = 'auto';
		o.rmempty = false;
		o.value('auto', _('Automatic (pwmfan / writable PWM)'));
		pwmOptions.forEach(function(item) {
			o.value(item.path, item.label);
		});
		o.validate = validateAutoPath;
		o.description = _('Use automatic detection or choose a specific PWM fan output (e.g. /sys/class/hwmon/hwmon0/pwm1).');

		o = s.taboption('hardware', form.Value, 'fan_hwmon', _('Hwmon device name'));
		o.default = 'auto';
		o.rmempty = false;
		o.depends('fan_file', 'auto');
		o.value('auto', _('auto (Automatic selection)'));
		pwmHwmonNames.forEach(function(name) {
			o.value(name, name);
		});
		o.description = _('Preferred hwmon name when PWM output is automatic (e.g. pwmfan). The pwmfan driver is preferred by default.');

		o = s.taboption('hardware', form.Value, 'enable_file', _('PWM mode control'));
		o.default = 'auto';
		o.rmempty = false;
		o.value('auto', _('Automatic (matching pwm_enable)'));
		enableOptions.forEach(function(item) {
			o.value(item.path, item.label);
		});
		o.validate = validateAutoPath;
		o.description = _('Optional pwmN_enable control used to select manual PWM mode (e.g. /sys/class/hwmon/hwmon0/pwm1_enable).');

		o = s.taboption('hardware', form.Value, 'cooling_device', _('Kernel cooling device'));
		o.default = 'auto';
		o.rmempty = false;
		o.value('auto', _('Automatic'));
		o.value('none', _('None (disabled)'));
		coolingOptions.forEach(function(item) {
			o.value(item.path, item.label);
		});
		o.validate = function(sectionId, value) {
			return value === 'none' ? true : validateAutoPath(sectionId, value);
		};
		o.description = _('Use automatic for a single pwm-fan device, select a cooling device directory (e.g. /sys/class/thermal/cooling_device0), or choose None when kernel fan control is handled elsewhere.');

		o = s.taboption('hardware', form.Value, 'temp_div', _('Temperature divisor'));
		o.default = '1000';
		o.value('1');
		o.value('1000');
		o.datatype = 'range(1,1000000)';
		o.rmempty = false;
		o.description = _('Divides the raw sensor value before control calculations. Standard Linux temperature inputs use 1000; sensors reporting whole degrees use 1.');

		kickSpeed = s.taboption('safety', form.Value, 'kick_speed', _('Start kick PWM'));
		kickSpeed.default = '255';
		kickSpeed.datatype = 'range(0,255)';
		kickSpeed.rmempty = false;
		kickSpeed.description = _('Brief PWM applied when a stopped fan starts. It helps fans that cannot start reliably at low duty. Set to 0 together with a zero duration to disable.');

		kickMs = s.taboption('safety', form.Value, 'kick_ms', _('Start kick duration'));
		kickMs.default = '500';
		kickMs.datatype = 'range(0,10000)';
		kickMs.rmempty = false;
		kickMs.description = _('How long the startup kick is applied. Unit: milliseconds.');
		kickMs.validate = function(sectionId, value) {
			if (Number(value) > 0 && Number(kickSpeed.formvalue(sectionId)) === 0)
				return _('Start kick PWM must be non-zero when a kick duration is configured.');
			return true;
		};

		o = s.taboption('safety', form.Value, 'fail_safe_speed', _('Sensor failure PWM'));
		o.default = '255';
		o.datatype = 'range(0,255)';
		o.rmempty = false;
		o.description = _('PWM used when the temperature sensor cannot be read. Keeping 255 is the safest choice.');

		o = s.taboption('safety', form.Value, 'exit_speed', _('Service exit PWM'));
		o.default = '255';
		o.datatype = 'range(0,255)';
		o.rmempty = false;
		o.description = _('PWM written when the service stops. Keeping the fan at full speed avoids losing cooling after an unexpected exit.');

		o = s.taboption('safety', form.Flag, 'debug', _('Debug logging'));
		o.default = o.disabled;
		o.rmempty = false;
		o.description = _('Write temperature, PWM and RPM values to the system log at every polling interval.');

		return m.render();
	}
});

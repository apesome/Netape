//! Balance and subscription information for saved profiles.

use chrono::{Datelike, Days, Months, Utc};
use reqwest::Url;
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
enum Period {
    FiveHour,
    Daily,
    Weekly,
    Monthly,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Meter {
    percentage: f64,
    reset_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    period: Option<Period>,
    balance: Option<f64>,
    balance_unit: Option<String>,
}

impl Meter {
    fn balance(amount: f64, currency: &str) -> Self {
        Self {
            percentage: 0.0,
            reset_at: 0,
            period: None,
            balance: Some(amount),
            balance_unit: Some(currency.into()),
        }
    }

    fn quota(used: f64, period: Option<Period>, reset: Option<i64>) -> Self {
        Self {
            percentage: used.clamp(0.0, 100.0),
            reset_at: reset.unwrap_or_default(),
            period,
            balance: None,
            balance_unit: None,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    quotas: Vec<Meter>,
    last_updated: i64,
}

#[derive(Serialize)]
pub struct UsageResult {
    success: bool,
    data: Option<Snapshot>,
    error: Option<String>,
}

impl UsageResult {
    fn unavailable(error: Option<String>) -> Self {
        Self {
            success: false,
            data: None,
            error,
        }
    }

    fn measured(quotas: Vec<Meter>) -> Self {
        Self {
            success: true,
            data: Some(Snapshot {
                quotas,
                last_updated: Utc::now().timestamp_millis(),
            }),
            error: None,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Account {
    DeepSeek,
    Moonshot(&'static str),
    Novita,
    StepFun(&'static str),
    SiliconFlow,
    KimiCoding,
    MiniMax,
    OpenCodeGo,
    OpenRouter,
    Zhipu,
    ZhipuBalance,
}

impl Account {
    fn route(base: &Url) -> Option<(Self, &'static str, &'static str)> {
        if base.scheme() != "https"
            || base.port().is_some()
            || !base.username().is_empty()
            || base.password().is_some()
            || base.query().is_some()
            || base.fragment().is_some()
        {
            return None;
        }
        let host = base.host_str()?;
        let route = match host {
            "api.deepseek.com" => (Self::DeepSeek, "api.deepseek.com", "/user/balance"),
            "api.moonshot.cn" => (
                Self::Moonshot("CNY"),
                "api.moonshot.cn",
                "/v1/users/me/balance",
            ),
            "api.moonshot.ai" => (
                Self::Moonshot("USD"),
                "api.moonshot.ai",
                "/v1/users/me/balance",
            ),
            "api.novita.ai" => (
                Self::Novita,
                "api.novita.ai",
                "/openapi/v1/billing/balance/detail",
            ),
            "api.stepfun.com" => (Self::StepFun("CNY"), "api.stepfun.com", "/v1/accounts"),
            "api.stepfun.ai" => (Self::StepFun("USD"), "api.stepfun.ai", "/v1/accounts"),
            "api.siliconflow.com" => (Self::SiliconFlow, "api.siliconflow.com", "/v1/user/info"),
            "api.kimi.com" if in_path(base, "/coding") => {
                (Self::KimiCoding, "api.kimi.com", "/coding/v1/usages")
            }
            "api.kimi.ai" if in_path(base, "/coding") => {
                (Self::KimiCoding, "api.kimi.ai", "/coding/v1/usages")
            }
            "api.minimax.cn" | "api.minimaxi.com" => {
                (Self::MiniMax, "api.minimaxi.com", "/v1/token_plan/remains")
            }
            "api.minimax.io" => (Self::MiniMax, "api.minimax.io", "/v1/token_plan/remains"),
            "opencode.ai" if in_path(base, "/zen/go") => {
                (Self::OpenCodeGo, "opencode.ai", "/zen/go/v1/usage")
            }
            "openrouter.ai" => (Self::OpenRouter, "openrouter.ai", "/api/v1/key"),
            "open.bigmodel.cn" => (
                Self::Zhipu,
                "open.bigmodel.cn",
                "/api/monitor/usage/quota/limit",
            ),
            "api.z.ai" => (Self::Zhipu, "api.z.ai", "/api/monitor/usage/quota/limit"),
            _ => return None,
        };
        Some(route)
    }

    fn readings(self, body: &Value) -> Vec<Meter> {
        match self {
            Self::DeepSeek => {
                let mut wallets = rows(&body["balance_infos"])
                    .filter_map(|row| {
                        let currency = row["currency"].as_str()?;
                        let amount = number(&row["total_balance"])?;
                        matches!(currency, "CNY" | "USD").then(|| Meter::balance(amount, currency))
                    })
                    .collect::<Vec<_>>();
                if wallets
                    .iter()
                    .any(|wallet| wallet.balance.unwrap_or_default() > 0.0)
                {
                    wallets.retain(|wallet| wallet.balance.unwrap_or_default() > 0.0);
                }
                wallets
            }
            Self::Moonshot(currency)
                if body["status"] != false
                    && body
                        .get("code")
                        .is_none_or(|code| *code == 0 || *code == "0") =>
            {
                balance(&body["data"]["available_balance"], 1.0, currency)
            }
            Self::Novita => balance(&body["availableBalance"], 10_000.0, "USD"),
            Self::StepFun(currency) => balance(&body["balance"], 1.0, currency),
            Self::SiliconFlow
                if body.get("status").is_none_or(|status| *status == true)
                    && body.get("code").is_none_or(|code| *code == 20000) =>
            {
                balance(&body["data"]["totalBalance"], 1.0, "USD")
            }
            Self::KimiCoding => kimi_readings(body),
            Self::MiniMax => minimax_readings(body),
            Self::OpenCodeGo => [
                ("rolling", Period::FiveHour),
                ("weekly", Period::Weekly),
                ("monthly", Period::Monthly),
            ]
            .into_iter()
            .filter_map(|(key, period)| {
                let window = &body["usage"][key];
                let used = number(&window["percent"])?;
                let reset = if used > 0.0 {
                    timestamp(&window["resetsAt"])
                } else {
                    None
                };
                Some(Meter::quota(used, Some(period), reset))
            })
            .collect(),
            Self::OpenRouter => key_limit(&body["data"]).into_iter().collect(),
            Self::Zhipu => zhipu_readings(body),
            Self::ZhipuBalance if body["success"] == true => {
                let data = &body["data"];
                number(&data["availableBalance"])
                    .or_else(|| number(&data["balance"]))
                    .map(|amount| Meter::balance(amount, "CNY"))
                    .into_iter()
                    .collect()
            }
            _ => Vec::new(),
        }
    }
}

fn in_path(url: &Url, prefix: &str) -> bool {
    url.path()
        .strip_prefix(prefix)
        .is_some_and(|suffix| suffix.is_empty() || suffix.starts_with('/'))
}

fn rows(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

fn number(value: &Value) -> Option<f64> {
    let result = value
        .as_f64()
        .or_else(|| value.as_str()?.parse::<f64>().ok())?;
    result.is_finite().then_some(result)
}

fn timestamp(value: &Value) -> Option<i64> {
    let time = value
        .as_i64()
        .or_else(|| value.as_str()?.parse().ok())
        .or_else(|| {
            chrono::DateTime::parse_from_rfc3339(value.as_str()?)
                .ok()
                .map(|date| date.timestamp_millis())
        })?;
    match time {
        1..=999_999_999_999
            if value
                .as_str()
                .is_none_or(|text| text.parse::<i64>().is_ok()) =>
        {
            Some(time * 1000)
        }
        1.. => Some(time),
        _ => None,
    }
}

fn balance(value: &Value, units_per_currency: f64, currency: &str) -> Vec<Meter> {
    number(value)
        .map(|amount| Meter::balance(amount / units_per_currency, currency))
        .into_iter()
        .collect()
}

fn kimi_readings(body: &Value) -> Vec<Meter> {
    use Period::*;
    let legacy_session = || {
        rows(&body["limits"])
            .filter(|limit| {
                let window = &limit["window"];
                let unit = window["timeUnit"]
                    .as_str()
                    .or_else(|| window["time_unit"].as_str());
                let minutes_per_unit = match unit
                    .map(|unit| unit.trim_start_matches("TIME_UNIT_").to_ascii_uppercase())
                    .as_deref()
                {
                    Some("MINUTE" | "MINUTES") => 1.0,
                    Some("HOUR" | "HOURS") => 60.0,
                    Some("DAY" | "DAYS") => 1440.0,
                    Some("WEEK" | "WEEKS") => 10_080.0,
                    _ => return true,
                };
                number(&window["duration"])
                    .is_none_or(|duration| duration * minutes_per_unit == 300.0)
            })
            .find_map(|limit| kimi_count(&limit["detail"], FiveHour))
    };
    [
        ("limit_5h", FiveHour),
        ("limit_7d", Weekly),
        ("limit_month_total", Monthly),
    ]
    .into_iter()
    .filter_map(|(field, period)| {
        let window = &body["usages"][field];
        if let Some(ratio) = number(&window["used_ratio"]) {
            return Some(Meter::quota(
                ratio * 100.0,
                Some(period),
                timestamp(&window["reset_time"]),
            ));
        }
        match period {
            FiveHour => legacy_session(),
            Weekly => kimi_count(&body["usage"], Weekly),
            _ => None,
        }
    })
    .collect()
}

fn kimi_count(window: &Value, period: Period) -> Option<Meter> {
    let limit = number(&window["limit"]).filter(|limit| *limit > 0.0)?;
    let used = number(&window["remaining"])
        .map(|left| limit - left)
        .or_else(|| number(&window["used"]))?;
    Some(Meter::quota(
        used / limit * 100.0,
        Some(period),
        timestamp(&window["resetTime"]),
    ))
}

fn minimax_readings(body: &Value) -> Vec<Meter> {
    if body
        .get("base_resp")
        .is_some_and(|response| response["status_code"] != 0)
    {
        return Vec::new();
    }
    let Some(bucket) = ["general", "MiniMax-M*"]
        .into_iter()
        .find_map(|name| rows(&body["model_remains"]).find(|row| row["model_name"] == name))
    else {
        return Vec::new();
    };
    [
        (Period::FiveHour, "current_interval", "end_time"),
        (Period::Weekly, "current_weekly", "weekly_end_time"),
    ]
    .into_iter()
    .filter_map(|(period, prefix, resets)| {
        let limit = number(&bucket[format!("{prefix}_total_count")]).filter(|limit| *limit > 0.0);
        let state = bucket[format!("{prefix}_status")].as_i64();
        if period == Period::Weekly
            && (state.is_some_and(|state| state != 1) || (state.is_none() && limit.is_none()))
        {
            return None;
        }
        let remaining = number(&bucket[format!("{prefix}_remaining_percent")])
            .or_else(|| Some(number(&bucket[format!("{prefix}_usage_count")])? * 100.0 / limit?))?;
        Some(Meter::quota(
            100.0 - remaining,
            Some(period),
            timestamp(&bucket[resets]),
        ))
    })
    .collect()
}

fn key_limit(key: &Value) -> Option<Meter> {
    let cap = number(&key["limit"]).filter(|limit| *limit > 0.0)?;
    let today = Utc::now().date_naive();
    let (period, used_field, reset_date) = match key["limit_reset"].as_str() {
        Some("daily") => (Some(Period::Daily), "usage_daily", today.succ_opt()),
        Some("weekly") => (
            Some(Period::Weekly),
            "usage_weekly",
            today.checked_add_days(Days::new(
                7 - u64::from(today.weekday().num_days_from_monday()),
            )),
        ),
        Some("monthly") => (
            Some(Period::Monthly),
            "usage_monthly",
            today
                .with_day(1)
                .and_then(|start| start.checked_add_months(Months::new(1))),
        ),
        _ => (None, "usage", None),
    };
    let spent = number(&key["limit_remaining"])
        .map(|left| cap - left)
        .or_else(|| number(&key[used_field]))?;
    let reset = reset_date
        .and_then(|date| date.and_hms_opt(0, 0, 0))
        .map(|time| time.and_utc().timestamp_millis());
    Some(Meter::quota(spent / cap * 100.0, period, reset))
}

fn zhipu_period(row: &Value) -> Option<Period> {
    use Period::*;
    let unit = row["unit"].as_i64()?;
    let count = row["number"].as_i64();
    let minutes = match (unit, count) {
        (1, Some(n)) => n.checked_mul(1440),
        (3, Some(n)) => n.checked_mul(60),
        (5, Some(n)) => Some(n),
        (6, Some(n)) => n.checked_mul(10_080),
        _ => None,
    };
    match (minutes, unit) {
        (Some(300), _) | (_, 3) => Some(FiveHour),
        (Some(1440), _) => Some(Daily),
        (Some(10_080), _) | (_, 6) => Some(Weekly),
        (Some(43_200), _) => Some(Monthly),
        _ => None,
    }
}

fn zhipu_readings(body: &Value) -> Vec<Meter> {
    if body["success"] == false {
        return Vec::new();
    }
    let mut quotas = Vec::<Meter>::new();
    for item in rows(&body["data"]["limits"]) {
        let kind = item["type"].as_str().unwrap_or_default();
        if !kind.eq_ignore_ascii_case("TOKENS_LIMIT") && !kind.eq_ignore_ascii_case("CREDIT_LIMIT")
        {
            continue;
        }
        let Some(percentage) = number(&item["percentage"]) else {
            continue;
        };
        let period = zhipu_period(item);
        if period.is_some() && quotas.iter().any(|entry| entry.period == period) {
            continue;
        }
        let reset = timestamp(&item["nextResetTime"]).filter(|reset| {
            period != Some(Period::FiveHour) || *reset <= Utc::now().timestamp_millis() + 19_800_000
        });
        quotas.push(Meter::quota(percentage, period, reset));
    }
    if quotas.iter().any(|meter| meter.period.is_some()) {
        quotas.retain(|meter| meter.period.is_some());
    } else if quotas.len() == 1 {
        quotas[0].period = Some(Period::FiveHour);
    }
    quotas.sort_by_key(|meter| meter.period);
    quotas
}

async fn load(client: &reqwest::Client, endpoint: &str, auth: &str) -> Result<Value, String> {
    let mut response = client
        .get(endpoint)
        .header(reqwest::header::AUTHORIZATION, auth)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .map_err(|_| "Unable to reach the usage API")?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401 => "Usage authentication failed (HTTP 401)".into(),
            403 => "Usage access denied; check the key and subscription (HTTP 403)".into(),
            code => format!("Usage API error (HTTP {code})"),
        });
    }
    const MAX_RESPONSE: usize = 1_000_000;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "Interrupted usage response")?
    {
        if chunk.len() > MAX_RESPONSE - bytes.len() {
            return Err("Usage response exceeded limit".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "Invalid usage API response".into())
}

async fn query(base: Url, key: &str) -> Result<UsageResult, String> {
    let Some((account, host, path)) = Account::route(&base) else {
        return Ok(UsageResult::unavailable(Some(
            "AI_USAGE_UNSUPPORTED".into(),
        )));
    };
    if key.trim().is_empty() {
        return Ok(UsageResult::unavailable(Some("API key is empty".into())));
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|_| "Cannot create usage client")?;
    let auth = if account == Account::Zhipu {
        key.to_owned()
    } else {
        format!("Bearer {key}")
    };
    let result = load(&client, &format!("https://{host}{path}"), &auth).await;
    let result = match result {
        Ok(body)
            if account == Account::Zhipu
                && host == "open.bigmodel.cn"
                && body["success"] == false
                && body["code"] == 500
                && body["msg"].as_str().is_some_and(|message| {
                    message.to_ascii_lowercase().contains("coding plan")
                }) =>
        {
            load(
                &client,
                "https://open.bigmodel.cn/api/biz/account/query-customer-account-report",
                &auth,
            )
            .await
            .map(|body| Account::ZhipuBalance.readings(&body))
        }
        Ok(body) => Ok(account.readings(&body)),
        Err(error) => Err(error),
    };
    Ok(match result {
        Ok(meters) if !meters.is_empty() => UsageResult::measured(meters),
        Ok(_) if account == Account::OpenRouter => UsageResult::unavailable(None),
        Ok(_) => UsageResult::unavailable(Some("No usage data available".into())),
        Err(error) => UsageResult::unavailable(Some(error)),
    })
}

#[tauri::command]
pub async fn ai_usage_get(
    profile_id: String,
    state: tauri::State<'_, crate::app_state::AppState>,
) -> Result<UsageResult, String> {
    let profile = crate::ai::load_config(&state)?
        .profiles
        .into_iter()
        .find(|profile| profile.id == profile_id)
        .ok_or("AI profile not found")?;
    crate::ai_catalog::normalized_base(&profile.base_url)?;
    let base = Url::parse(profile.base_url.trim()).map_err(|_| "Invalid usage API URL")?;
    let key = crate::ai::api_key(&profile_id)?.unwrap_or_default();
    query(base, &key).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn usage_keys_are_routed_only_to_supported_hosts_and_plans() {
        for url in [
            "http://api.deepseek.com/v1",
            "https://api.deepseek.com.evil.test/v1",
            "https://user@api.deepseek.com/v1",
            "https://api.deepseek.com:8443/v1",
            "https://api.deepseek.com/v1?auth=x",
            "https://api.kimi.com/coding-backup",
            "https://opencode.ai/zen/v1",
            "https://api.siliconflow.cn/v1",
        ] {
            assert!(Account::route(&Url::parse(url).unwrap()).is_none(), "{url}");
        }
        let url = Url::parse("https://api.moonshot.ai/v1").unwrap();
        let (account, host, path) = Account::route(&url).unwrap();
        assert!(account == Account::Moonshot("USD"));
        assert_eq!(host, "api.moonshot.ai");
        assert_eq!(path, "/v1/users/me/balance");
    }

    #[test]
    fn wire_shape_keeps_zero_balances_and_real_quota_windows() {
        let wallets = Account::DeepSeek.readings(&json!({
            "balance_infos": [{"currency":"USD","total_balance":"0"}]
        }));
        assert_eq!(wallets[0].balance, Some(0.0));
        let meters = Account::KimiCoding.readings(&json!({
            "usages": {"limit_5h":{"used_ratio":0.25,"reset_time":1700000000}},
            "usage": {"limit":80,"remaining":40},
            "limits": [{"detail":{"limit":40,"remaining":9}}]
        }));
        let payload = serde_json::to_value(UsageResult::measured(meters)).unwrap();
        assert_eq!(payload["data"]["quotas"][0]["period"], "fiveHour");
        assert_eq!(payload["data"]["quotas"][0]["percentage"], 25.0);
        assert_eq!(payload["data"]["quotas"][0]["resetAt"], 1700000000000_i64);
        assert_eq!(payload["data"]["quotas"][1]["period"], "weekly");
        assert_eq!(payload["data"]["quotas"][1]["percentage"], 50.0);
        assert_eq!(payload["data"]["quotas"].as_array().unwrap().len(), 2);
    }

    #[test]
    fn openrouter_requires_a_cap_and_measures_only_the_current_key() {
        assert!(Account::OpenRouter
            .readings(&json!({"data":{"usage":3}}))
            .is_empty());
        let meters = Account::OpenRouter.readings(&json!({
            "data": {"limit":50,"limit_remaining":40,"usage":77}
        }));
        assert_eq!(meters[0].percentage, 20.0);
        assert!(meters[0].balance.is_none());
    }
}

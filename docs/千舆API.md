## 地理编码

基础服务

全部能力

将地址转换为 GCJ-02 经纬度。

**POST**`https://aicloud.amap.com/rest/api/qianyu/lbs/geo`



### 输入参数

请求体为 JSON。业务参数放在必填的 request 对象中，requestId 是可选的顶层字段。

通过 HTTP 请求头 key 传入 API Key。



### 输出参数

成功时 code 为 0，业务结果在 data 中。以下是该接口的业务字段。



#### 公共响应字段



### 输入示例

```
curl -X POST "https://aicloud.amap.com/rest/api/qianyu/lbs/geo" \
  -H "key: ${QIANYU_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-binary '{
  "request": {
    "address": "北京市东城区景山前街4号"
  }
}'
```

### 输出示例

以下为成功响应的格式示例，实际值随请求变化。

```
{
  "code": 0,
  "message": "success",
  "data": {
    "count": 1,
    "geocodes": [
      {
        "formattedAddress": "北京市东城区景山前街4号",
        "province": "北京市",
        "city": "北京市",
        "district": "东城区",
        "adcode": "110101",
        "citycode": "010",
        "location": "116.397,39.917",
        "coordinate": {
          "longitude": 116.397,
          "latitude": 39.917
        },
        "level": "门牌号"
      }
    ]
  }
}
```

## 逆地理编码

基础服务

全部能力

查询坐标对应的地址，可批量查询并获取所在 AOI。

**POST**`https://aicloud.amap.com/rest/api/qianyu/lbs/regeocode`



### 输入参数

请求体为 JSON。业务参数放在必填的 request 对象中，requestId 是可选的顶层字段。

通过 HTTP 请求头 key 传入 API Key。



### 输出参数

成功时 code 为 0，业务结果在 data 中。以下是该接口的业务字段。



#### 公共响应字段



### 输入示例

```
curl -X POST "https://aicloud.amap.com/rest/api/qianyu/lbs/regeocode" \
  -H "key: ${QIANYU_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-binary '{
  "request": {
    "longitude": 116.397,
    "latitude": 39.917
  }
}'
```

### 输出示例

以下为成功响应的格式示例，实际值随请求变化。

```
{
  "code": 0,
  "message": "success",
  "data": {
    "count": 1,
    "results": [
      {
        "coordinate": {
          "longitude": 116.397,
          "latitude": 39.917
        },
        "address": {
          "formattedAddress": "北京市东城区景山前街4号",
          "province": "北京市",
          "city": "北京市",
          "district": "东城区",
          "adcode": "110101",
          "citycode": "010",
          "country": "中国"
        }
      }
    ]
  }
}
```

## 关键词地点搜索

基础服务

全部能力

按关键词和城市搜索地点，支持批量查询。

**POST**`https://aicloud.amap.com/rest/api/qianyu/lbs/text-search`



### 输入参数

请求体为 JSON。业务参数放在必填的 request 对象中，requestId 是可选的顶层字段。

通过 HTTP 请求头 key 传入 API Key。



### 输出参数

成功时 code 为 0，业务结果在 data 中。以下是该接口的业务字段。



#### 公共响应字段



### 输入示例

```
curl -X POST "https://aicloud.amap.com/rest/api/qianyu/lbs/text-search" \
  -H "key: ${QIANYU_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-binary '{
  "request": {
    "keywords": "故宫博物院",
    "city": "北京"
  }
}'
```

### 输出示例

以下为成功响应的格式示例，实际值随请求变化。

```
{
  "code": 0,
  "message": "success",
  "data": {
    "result": {
      "status": "1",
      "info": "OK",
      "infocode": "10000",
      "count": 1,
      "pois": [
        {
          "id": "B000A8UIN8",
          "name": "故宫博物院",
          "address": "景山前街4号",
          "location": "116.397029,39.917839",
          "region": {
            "province": "北京市",
            "city": "北京市",
            "district": "东城区"
          }
        }
      ],
      "suggestion": {
        "keywords": [],
        "cities": []
      }
    }
  }
}
```

## 路线规划

基础服务

全部能力

规划步行、驾车或公交路线。

**POST**`https://aicloud.amap.com/rest/api/qianyu/lbs/direction`



### 输入参数

请求体为 JSON。业务参数放在必填的 request 对象中，requestId 是可选的顶层字段。

通过 HTTP 请求头 key 传入 API Key。



### 输出参数

成功时 code 为 0，业务结果在 data 中。以下是该接口的业务字段。



#### 公共响应字段



### 输入示例

```
curl -X POST "https://aicloud.amap.com/rest/api/qianyu/lbs/direction" \
  -H "key: ${QIANYU_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-binary '{
  "request": {
    "mode": "walking",
    "origin": "116.4,39.9",
    "destination": "116.41,39.91"
  }
}'
```

### 输出示例

以下为成功响应的格式示例，实际值随请求变化。

```
{
  "code": 0,
  "message": "success",
  "data": {
    "status": "1",
    "infocode": "10000",
    "route": {
      "origin": "116.4,39.9",
      "destination": "116.41,39.91",
      "paths": [
        {
          "distance": "1600",
          "duration": "1200",
          "steps": [
            {
              "instruction": "沿道路向北步行"
            }
          ]
        }
      ]
    }
  }
}
```

## 路线规划

基础服务

全部能力

规划步行、驾车或公交路线。

**POST**`https://aicloud.amap.com/rest/api/qianyu/lbs/direction`



### 输入参数

请求体为 JSON。业务参数放在必填的 request 对象中，requestId 是可选的顶层字段。

通过 HTTP 请求头 key 传入 API Key。



### 输出参数

成功时 code 为 0，业务结果在 data 中。以下是该接口的业务字段。



#### 公共响应字段



### 输入示例

```
curl -X POST "https://aicloud.amap.com/rest/api/qianyu/lbs/direction" \
  -H "key: ${QIANYU_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-binary '{
  "request": {
    "mode": "walking",
    "origin": "116.4,39.9",
    "destination": "116.41,39.91"
  }
}'
```

### 输出示例

以下为成功响应的格式示例，实际值随请求变化。

```
{
  "code": 0,
  "message": "success",
  "data": {
    "status": "1",
    "infocode": "10000",
    "route": {
      "origin": "116.4,39.9",
      "destination": "116.41,39.91",
      "paths": [
        {
          "distance": "1600",
          "duration": "1200",
          "steps": [
            {
              "instruction": "沿道路向北步行"
            }
          ]
        }
      ]
    }
  }
}
```

## 个人地图

基础服务

全部能力

将行程和地点生成可分享的地图与二维码链接。

**POST**`https://aicloud.amap.com/rest/api/qianyu/lbs/personal-map`



### 输入参数

请求体为 JSON。业务参数放在必填的 request 对象中，requestId 是可选的顶层字段。

通过 HTTP 请求头 key 传入 API Key。



### 输出参数

成功时 code 为 0，业务结果在 data 中。以下是该接口的业务字段。



#### 公共响应字段



### 输入示例

```
curl -X POST "https://aicloud.amap.com/rest/api/qianyu/lbs/personal-map" \
  -H "key: ${QIANYU_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-binary '{
  "request": {
    "orgName": "北京一日游",
    "sceneType": 2,
    "lineList": [
      {
        "title": "第一天",
        "pointInfoList": [
          {
            "name": "故宫博物院",
            "poiId": "B000A8UIN8",
            "lon": 116.397029,
            "lat": 39.917839
          }
        ]
      }
    ]
  }
}'
```

### 输出示例

以下为成功响应的格式示例，实际值随请求变化。

```
{
  "code": 0,
  "message": "success",
  "data": {
    "schemaUrl": "<schemaUrl>",
    "qrCodeUrl": "<qrCodeUrl>",
    "lineList": [
      {
        "title": "第一天",
        "pointInfoList": [
          {
            "name": "故宫博物院",
            "poiId": "B000A8UIN8",
            "lon": 116.397029,
            "lat": 39.917839
          }
        ]
      }
    ]
  }
}
```

## 等时圈

空间分析

全部能力

计算从起点出发，在指定时间内可到达的范围。

**POST**`https://aicloud.amap.com/rest/api/qianyu/task/submit/isochrone`



**异步任务的调用顺序**

提交后保存回执中的 taskId 和 taskType。用它们查询进度，成功完成后再获取结果。两次查询均不另收费。

查询任务状态获取任务结果

### 输入参数

请求体为 JSON。业务参数放在必填的 request 对象中，requestId 是可选的顶层字段。

通过 HTTP 请求头 key 传入 API Key。



### 输出参数

成功提交时 data 返回任务回执，最终业务数据由获取任务结果接口返回。



**任务完成后返回** · 等时圈边界 polygon，可用于下一次围栏分析。

#### 公共响应字段



### 输入示例

```
curl -X POST "https://aicloud.amap.com/rest/api/qianyu/task/submit/isochrone" \
  -H "key: ${QIANYU_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-binary '{
  "request": {
    "location": "116.4,39.9",
    "travelTimeMinutes": 15
  }
}'
```

### 输出示例

以下为成功响应的格式示例，实际值随请求变化。

```
{
  "code": 0,
  "message": "success",
  "data": {
    "taskId": "<taskId>",
    "taskType": "ISOCHRONE_TASK"
  }
}
```

## 单地点客群画像

空间分析

全部能力

查询单个地点的到访规模与人群画像。

**POST**`https://aicloud.amap.com/rest/api/qianyu/task/submit/traffic-profile`



**异步任务的调用顺序**

提交后保存回执中的 taskId 和 taskType。用它们查询进度，成功完成后再获取结果。两次查询均不另收费。

查询任务状态获取任务结果

### 输入参数

请求体为 JSON。业务参数放在必填的 request 对象中，requestId 是可选的顶层字段。

通过 HTTP 请求头 key 传入 API Key。



### 输出参数

成功提交时 data 返回任务回执，最终业务数据由获取任务结果接口返回。



**任务完成后返回** · 指定地点的到访规模与所选画像维度。

#### 公共响应字段



### 输入示例

```
curl -X POST "https://aicloud.amap.com/rest/api/qianyu/task/submit/traffic-profile" \
  -H "key: ${QIANYU_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-binary '{
  "request": {
    "area": {
      "location": "116.4,39.9",
      "radius": 500
    },
    "startTime": "20261217",
    "endTime": "20261217"
  }
}'
```

### 输出示例

以下为成功响应的格式示例，实际值随请求变化。

```
{
  "code": 0,
  "message": "success",
  "data": {
    "taskId": "<taskId>",
    "taskType": "PROFILE_SQL_TASK"
  }
}
```

## 多地点合并画像

空间分析

全部能力

合并多个地点的到访人群，去重后生成整体画像。

**POST**`https://aicloud.amap.com/rest/api/qianyu/task/submit/crowd-profile`



**异步任务的调用顺序**

提交后保存回执中的 taskId 和 taskType。用它们查询进度，成功完成后再获取结果。两次查询均不另收费。

查询任务状态获取任务结果

### 输入参数

请求体为 JSON。业务参数放在必填的 request 对象中，requestId 是可选的顶层字段。

通过 HTTP 请求头 key 传入 API Key。



### 输出参数

成功提交时 data 返回任务回执，最终业务数据由获取任务结果接口返回。



**任务完成后返回** · 所有地点合并去重后的一份人群画像。

#### 公共响应字段



### 输入示例

```
curl -X POST "https://aicloud.amap.com/rest/api/qianyu/task/submit/crowd-profile" \
  -H "key: ${QIANYU_API_KEY}" \
  -H 'Content-Type: application/json' \
  --data-binary '{
  "request": {
    "locations": [
      {
        "area": {
          "location": "116.4,39.9",
          "radius": 500
        }
      },
      {
        "area": {
          "location": "116.41,39.91",
          "radius": 500
        }
      }
    ],
    "startTime": "20261217",
    "endTime": "20261217"
  }
}'
```

### 输出示例

以下为成功响应的格式示例，实际值随请求变化。

```
{
  "code": 0,
  "message": "success",
  "data": {
    "taskId": "<taskId>",
    "taskType": "CROWD_PROFILE_TASK"
  }
}
```

## 查询任务状态

任务查询

全部能力

使用提交回执中的任务标识查询状态和进度。

**GET**`https://aicloud.amap.com/rest/api/qianyu/task/status`



### 输入参数

参数通过 URL 查询字符串传入。

通过 HTTP 请求头 key 传入 API Key。



### 输出参数

成功时 code 为 0，业务结果在 data 中。以下是该接口的业务字段。



#### 公共响应字段



### 输入示例

请把示例中的 <taskId> 和 <taskType> 替换为同一次异步提交回执中的值。

```
curl -G "https://aicloud.amap.com/rest/api/qianyu/task/status" \
  -H "key: ${QIANYU_API_KEY}" \
  --data-urlencode 'taskId=<taskId>' \
  --data-urlencode 'taskType=<taskType>'
```

### 输出示例

以下为成功响应的格式示例，实际值随请求变化。

```
{
  "code": 0,
  "message": "success",
  "data": {
    "taskId": "<taskId>",
    "status": 2,
    "statusName": "已完成",
    "phase": "DONE",
    "type": "ISOCHRONE_TASK",
    "percent": 100,
    "executionTime": 2.5
  }
}
```

## 获取任务结果

任务查询

全部能力

使用原任务标识获取结果或下载引用。

**GET**`https://aicloud.amap.com/rest/api/qianyu/task/result`



### 输入参数

参数通过 URL 查询字符串传入。

通过 HTTP 请求头 key 传入 API Key。



### 输出参数

成功时 code 为 0，业务结果在 data 中。以下是该接口的业务字段。



#### 公共响应字段



### 输入示例

请把示例中的 <taskId> 和 <taskType> 替换为同一次异步提交回执中的值。

```
curl -G "https://aicloud.amap.com/rest/api/qianyu/task/result" \
  -H "key: ${QIANYU_API_KEY}" \
  --data-urlencode 'taskId=<taskId>' \
  --data-urlencode 'taskType=<taskType>'
```

### 输出示例

以下为成功响应的格式示例，实际值随请求变化。

```
{
  "code": 0,
  "message": "success",
  "data": {
    "taskId": "<taskId>",
    "status": 2,
    "statusName": "已完成",
    "result": {
      "count": 10
    }
  }
}
```
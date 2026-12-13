// MY-62: pinned editorial hypotheses. Never used as an eligibility decision.
type Route = {
  characterVersion: number;
  consumerModelRefs: {id:string; version:string; revision:number; role:"primary"|"contrast"}[];
  reach:string;
  returnReason:string;
  purchaseCondition:string;
  boundary:string;
};
const routes: Record<string, Route> = {
  "x_dekio_g": {
    "characterVersion": 1,
    "consumerModelRefs": [
      {
        "id": "dating-fatigue-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "primary"
      },
      {
        "id": "marriage-search-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "contrast"
      }
    ],
    "reach": "段取りの偏りに名前がつく",
    "returnReason": "誘う側と断る側の両方が見える会話",
    "purchaseCondition": "利用中の不便を具体的に解消する比較資料",
    "boundary": "自動投稿停止中。再開権限なし"
  },
  "threads_uwaki_neko_xx": {
    "characterVersion": 2,
    "consumerModelRefs": [
      {
        "id": "relationship-repair-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "primary"
      },
      {
        "id": "romance-observer-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "contrast"
      }
    ],
    "reach": "謝罪と安心が戻る時点のずれ",
    "returnReason": "話せる範囲と距離を置く選択の整理",
    "purchaseCondition": "相談を自ら希望し料金と守秘の条件を比較する時だけ",
    "boundary": "相談への不安誘導禁止。note限定案件をSNSに転用しない"
  },
  "threads_minami__renai": {
    "characterVersion": 7,
    "consumerModelRefs": [
      {
        "id": "romance-observer-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "primary"
      },
      {
        "id": "marriage-search-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "contrast"
      }
    ],
    "reach": "表向きの平静と内心の小さなずれ",
    "returnReason": "結論を押し付けない異なる視点",
    "purchaseCondition": "有料導線を前提にしない",
    "boundary": "私的経験の捏造禁止。フォローと購入を分ける"
  },
  "threads_chinsukedt": {
    "characterVersion": 2,
    "consumerModelRefs": [
      {
        "id": "dating-fatigue-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "primary"
      },
      {
        "id": "marriage-search-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "contrast"
      }
    ],
    "reach": "段取りの偏りに名前がつく",
    "returnReason": "誘う側と断る側の両方が見える会話",
    "purchaseCondition": "利用中の不便を具体的に解消する比較資料",
    "boundary": "負担を描く。性別への攻撃にしない"
  },
  "x_ANZU_mocomoco": {
    "characterVersion": 1,
    "consumerModelRefs": [
      {
        "id": "japan-context-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "primary"
      },
      {
        "id": "romance-observer-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "contrast"
      }
    ],
    "reach": "直訳で消える状況の違い",
    "returnReason": "英語で場面別の別解と自然な聞き返し",
    "purchaseCondition": "本人が会話練習を望む場合に限り場面別教材",
    "boundary": "自動投稿停止中。再開権限なし"
  },
  "threads_otonano_reset": {
    "characterVersion": 2,
    "consumerModelRefs": [
      {
        "id": "qualification-investment-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "primary"
      },
      {
        "id": "english-restart-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "contrast"
      }
    ],
    "reach": "知識不足と英文の読み違いを分ける",
    "returnReason": "実際につまずく条件や時点の読み方",
    "purchaseCondition": "既存教材で埋まらない弱点と見本が一致する場合の補助教材",
    "boundary": "教材botと分離。既刊本文を転載しない"
  },
  "threads_plansetting": {
    "characterVersion": 4,
    "consumerModelRefs": [
      {
        "id": "work-life-choice-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "primary"
      }
    ],
    "reach": "給与明細に出ない時間コスト",
    "returnReason": "条件を一つ変えると選択が逆転する事例",
    "purchaseCondition": "具体的な条件で転職先を比較する段階の情報",
    "boundary": "生活上の比較。転職意思やSNS掲載可を推定しない"
  },
  "threads_date_blueprints": {
    "characterVersion": 5,
    "consumerModelRefs": [
      {
        "id": "marriage-search-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "primary"
      },
      {
        "id": "dating-fatigue-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "contrast"
      }
    ],
    "reach": "建前と実際の選択のずれ",
    "returnReason": "初回の前後で変わる判断の具体例",
    "purchaseCondition": "利用中の制約があり条件比較を求める当事者だけ",
    "boundary": "傍観者への登録誘導を避ける"
  },
  "threads_silentstep2026": {
    "characterVersion": 5,
    "consumerModelRefs": [
      {
        "id": "english-restart-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "primary"
      }
    ],
    "reach": "誤読した一点が分かる",
    "returnReason": "次の文でも使える読み直し方",
    "purchaseCondition": "同じ構文で繰り返しつまずき自力練習を望む場合の演習素材",
    "boundary": "教材botと分離。既刊本文を転載しない"
  },
  "threads_elk.2086006": {
    "characterVersion": 3,
    "consumerModelRefs": [
      {
        "id": "japan-context-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "primary"
      },
      {
        "id": "romance-observer-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "contrast"
      }
    ],
    "reach": "直訳で消える状況の違い",
    "returnReason": "英語で場面別の別解と自然な聞き返し",
    "purchaseCondition": "本人が会話練習を望む場合に限り場面別教材",
    "boundary": "英語主体。国籍や性別から相手の意図を決めない"
  },
  "threads_jellyfish.1619959": {
    "characterVersion": 10,
    "consumerModelRefs": [
      {
        "id": "daishu-consumer",
        "version": "1.7",
        "revision": 8,
        "role": "primary"
      }
    ],
    "reach": "初見で伝わる日常のずれ",
    "returnReason": "対象外",
    "purchaseCondition": "対象外",
    "boundary": "題材と文体を優先。販促・フォロー獲得を目標にしない"
  },
  "threads_velvetrain8": {
    "characterVersion": 2,
    "consumerModelRefs": [
      {
        "id": "workplace-reading-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "primary"
      },
      {
        "id": "english-restart-consumer",
        "version": "0.1",
        "revision": 1,
        "role": "contrast"
      }
    ],
    "reach": "主体と条件の切れ目",
    "returnReason": "確認先を明確にできる読み方",
    "purchaseCondition": "反復作業の負荷があり短い練習を必要とする人向け教材",
    "boundary": "教材botと分離。法律助言・既刊本文転載禁止"
  }
};

export function audienceContext(accountId:string, characterVersion:number) {
  const route = Object.prototype.hasOwnProperty.call(routes, accountId) ? routes[accountId] : undefined;
  if (!route || route.characterVersion !== characterVersion) {
    return { status: route ? "version_mismatch" : "unmapped", consumerModelRefs: [],
      advisoryOnly:true, authorizesPromotion:false, purchaseCondition:null,
      instruction: "Use the current account concept only. Never infer purchase intent." };
  }
  return {
    ...route, status:"hypothesis", advisoryOnly:true, authorizesPromotion:false,
    instruction:"Use reach and returnReason separately. Read My Portal consumer_model_get({id,version}) when available. Preserve account voice. Never quote the model or infer a sale. Keep all eligibility and editorial gates.",
  };
}

/** Deliberately exclude purchase suggestions from the writer prompt. */
export function audiencePrompt(accountId:string, version:number): string {
  const context = audienceContext(accountId, version);
  if (!("reach" in context)) return "";
  return [
    "", "[Reader hypothesis, subordinate to the account and publication rules]",
    "Do not quote these notes, assume personal attributes, or add a sales pitch.",
    "Initial interest: " + context.reach,
    "Return interest: " + context.returnReason,
    "Boundary: " + context.boundary,
  ].join("\n");
}

// Copyright (c) 2015-present Mattermost, Inc. All Rights Reserved.
// See LICENSE.txt for license information.

package app

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"

	"github.com/pkg/errors"

	"github.com/mattermost/mattermost/server/public/model"
	"github.com/mattermost/mattermost/server/public/shared/mlog"
	"github.com/mattermost/mattermost/server/public/shared/request"
)

// AuthenticateUserWithOIDCPassword authenticates a user against the configured
// OpenID Connect provider using the OAuth2 resource owner password credentials
// grant (direct access grant), then resolves or provisions the Mattermost
// account through the standard OAuth login path.
func (a *App) AuthenticateUserWithOIDCPassword(rctx request.CTX, loginId, password string) (*model.User, bool, *model.AppError) {
	config := a.Config()
	if !*config.OpenIdSettings.Enable {
		return nil, false, model.NewAppError("AuthenticateUserWithOIDCPassword", "app.user.login.oidc.disabled.app_error", nil, "", http.StatusNotFound)
	}

	provider, appErr := a.getSSOProvider(model.ServiceOpenid)
	if appErr != nil {
		return nil, false, appErr
	}

	sso, ssoErr := provider.GetSSOSettings(rctx, config, model.ServiceOpenid)
	if ssoErr != nil {
		return nil, false, model.NewAppError("AuthenticateUserWithOIDCPassword.GetSSOSettings", "api.user.get_authorization_code.endpoint.app_error", nil, "", http.StatusNotImplemented).Wrap(ssoErr)
	}

	p := url.Values{}
	p.Set("client_id", *sso.Id)
	p.Set("client_secret", *sso.Secret)
	p.Set("username", loginId)
	p.Set("password", password)
	p.Set("grant_type", "password")
	p.Set("scope", *sso.Scope)

	req, requestErr := http.NewRequest("POST", *sso.TokenEndpoint, strings.NewReader(p.Encode()))
	if requestErr != nil {
		return nil, false, model.NewAppError("AuthenticateUserWithOIDCPassword", "api.user.authorize_oauth_user.token_failed.app_error", nil, "", http.StatusInternalServerError).Wrap(requestErr)
	}

	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")

	resp, err := a.HTTPService().MakeClient(false).Do(req)
	if err != nil {
		return nil, false, model.NewAppError("AuthenticateUserWithOIDCPassword", "api.user.authorize_oauth_user.token_failed.app_error", nil, "", http.StatusInternalServerError).Wrap(err)
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxOAuthTokenResponseSize))
	var ar *model.AccessResponse
	if err == nil {
		err = json.Unmarshal(body, &ar)
	}
	if err != nil || resp.StatusCode != http.StatusOK || ar == nil || ar.AccessToken == "" {
		return nil, false, model.NewAppError("AuthenticateUserWithOIDCPassword", "api.user.login.invalid_credentials_email_username", nil, fmt.Sprintf("status_code=%d, error=%v", resp.StatusCode, err), http.StatusUnauthorized).Wrap(errors.New("oidc password grant failed"))
	}

	if strings.ToLower(ar.TokenType) != model.AccessTokenType {
		return nil, false, model.NewAppError("AuthenticateUserWithOIDCPassword", "api.user.authorize_oauth_user.bad_token.app_error", nil, "token_type="+ar.TokenType, http.StatusInternalServerError)
	}

	var userFromToken *model.User
	if ar.IdToken != "" {
		userFromToken, err = provider.GetUserFromIdToken(rctx, ar.IdToken)
		if err != nil {
			return nil, false, model.NewAppError("AuthenticateUserWithOIDCPassword", "api.user.authorize_oauth_user.token_failed.app_error", nil, "", http.StatusInternalServerError).Wrap(err)
		}
	}

	req, requestErr = http.NewRequest("GET", *sso.UserAPIEndpoint, nil)
	if requestErr != nil {
		return nil, false, model.NewAppError("AuthenticateUserWithOIDCPassword", "api.user.authorize_oauth_user.service.app_error", map[string]any{"Service": model.ServiceOpenid}, "", http.StatusInternalServerError).Wrap(requestErr)
	}

	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+ar.AccessToken)

	resp, err = a.HTTPService().MakeClient(false).Do(req)
	if err != nil {
		return nil, false, model.NewAppError("AuthenticateUserWithOIDCPassword", "api.user.authorize_oauth_user.service.app_error", map[string]any{"Service": model.ServiceOpenid}, "", http.StatusInternalServerError).Wrap(err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		bodyBytes, _ := io.ReadAll(resp.Body)
		rctx.Logger().Error("Error getting OAuth user", mlog.Int("response", resp.StatusCode), mlog.String("body_string", string(bodyBytes)))
		return nil, false, model.NewAppError("AuthenticateUserWithOIDCPassword", "api.user.authorize_oauth_user.response.app_error", nil, "response_body="+string(bodyBytes), http.StatusInternalServerError)
	}

	userinfo, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, false, model.NewAppError("AuthenticateUserWithOIDCPassword", "api.user.authorize_oauth_user.service.app_error", map[string]any{"Service": model.ServiceOpenid}, "", http.StatusInternalServerError).Wrap(err)
	}

	return a.LoginByOAuth(rctx, model.ServiceOpenid, bytes.NewReader(userinfo), "", "", userFromToken)
}

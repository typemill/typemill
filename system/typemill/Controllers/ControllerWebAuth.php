<?php

namespace Typemill\Controllers;

use Psr\Http\Message\ServerRequestInterface as Request;
use Psr\Http\Message\ResponseInterface as Response;
use Slim\Routing\RouteContext;
use Typemill\Models\Validation;
use Typemill\Models\User;
use Typemill\Models\Mail;
use Typemill\Static\Translations;
use Typemill\Events\OnUserAuthenticate;


class ControllerWebAuth extends Controller
{
	public function show(Request $request, Response $response)
	{
	    return $this->c->get('view')->render($response, 'auth/login.twig', array_merge([
			'recover' 		=> $this->settings['recoverpw'] ?? false,
			'captcha' 		=> $this->settings['authcaptcha'] ?? false,
	    ], $this->getAuthPageSettings()));
	}
	
	public function login(Request $request, Response $response)
	{
        $input 			= $request->getParsedBody();

		# a new login attempt invalidates any previous pending 2FA state
		unset($_SESSION['authpending']);

		$validation		= new Validation();
		$securitylog 	= $this->settings['securitylog'] ?? false;
		$debug 			= $this->settings['displayErrorDetails'] ?? false;
		$authtitle 		= Translations::translate('Verification code missing?');
		$authtext 		= Translations::translate('If you did not receive an email with the verification code, then the username or password you entered was wrong. Please try again.');

		if($validation->signin($input) !== true)
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('login: invalid data');
			}

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('Wrong password or username, please try again.'));
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		# Use plugins (LDAP, SAML, OpenID, etc.)
		$authResult = $this->c->get('dispatcher')
		    ->dispatch(new OnUserAuthenticate($input), 'onUserAuthenticate')
		    ->getData();

		if(isset($authResult['authenticated']) && $authResult['authenticated'] === true)
		{
		    $user = new User();

		    # normalize username (required)
		    $username = $authResult['username'] ?? null;

		    if(!$username)
		    {
		        # invalid plugin response

				if($securitylog)
				{
					\Typemill\Static\Helpers::addLogEntry('login plugin: plugin did not return username.');
				}

		        return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		    }

		    # ensure user exists (plugin may have created it)
		    # set user with password, otherwise the login would overwrite the userfile without the password
		    if(!$user->setUserWithPassword($username))
		    {
				if($securitylog)
				{
					\Typemill\Static\Helpers::addLogEntry('login plugin: authenticated but user file not found.');
				}

		        return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		    }

		    $userdata = $user->getUserData();

		    # optional: allow plugin to override or inject userdata
		    if(isset($authResult['userdata']) && is_array($authResult['userdata']))
		    {
		        $userdata = array_merge($userdata, $authResult['userdata']);
		    }

		    # plugin authenticated the user, so mark the password stage as passed for this session/device
		    $this->setPendingAuth($userdata['username']);

		    # 2FA / authcode
		    if($this->showAuthcodePage($user, $userdata))
		    {
        return $this->c->get('view')->render($response, 'auth/authcode.twig', array_merge([
            'username'  => $userdata['username'],
            'authtitle' => $authtitle,
            'authtext'  => $authtext
        ], $this->getAuthPageSettings()));
		    }

		    $user->login();

		    $redirect = $this->getRedirectDestination($userdata['userrole']);

		    return $response
		        ->withHeader('Location', $this->routeParser->urlFor($redirect))
		        ->withStatus(302);
		}
		elseif(
			isset($authResult['authenticated']) && $authResult['authenticated'] === false &&
			isset($authResult['final']) && $authResult['final'] === true
		)
		{			
			# authentication failed and it should not proceed with normal authentication
			$message = "Authentication with plugin failed";

			if(!empty($authResult['message']))
			{
				$message = $authResult['message'];
			}

			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('login (Plugin): ' . $message);
			}

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate($message));
			}		 

			# plugin said authentication failed 
			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		$user = new User();

		if(!$user->setUserWithPassword($input['username']))
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('login: user not found');
			}

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('Wrong password or username, please try again.'));
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		$userdata 		= $user->getUserData();
		if($userdata && !password_verify($input['password'], $userdata['password']))
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('login: wrong password');
			}

			# invalidate any stored authcode, so that no valid code exists without a correct password
			$this->invalidateAuthcode($user);

			# always show authcode page, so attacker does not know if email or password was wrong or mail was send.
			# no code is generated and no mail is sent, but keep a similar delay to avoid a timing oracle.
	        if($this->isAuthcodeActive($this->settings))
	        {
				# a bit slower because sending mail takes some time usually
				usleep(rand(100000, 200000));

				# show authcode page
			    return $this->c->get('view')->render($response, 'auth/authcode.twig', array_merge([
					'username' 		=> $userdata['username'],
					'authtitle' 	=> $authtitle,
					'authtext' 		=> $authtext
			    ], $this->getAuthPageSettings()));
	        }

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('Wrong password or username, please try again.'));
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		# password verified: mark this session/device as passed the first factor before any authcode is accepted
		$this->setPendingAuth($userdata['username']);

		if($this->showAuthcodePage($user, $userdata))
		{
			# show authcode page
		    return $this->c->get('view')->render($response, 'auth/authcode.twig', array_merge([
				'username' 		=> $userdata['username'],
				'authtitle' 	=> $authtitle,
				'authtext'  	=> $authtext
		    ], $this->getAuthPageSettings()));			
		}

		# check if user has confirmed the account 
		if(isset($userdata['optintoken']) && $userdata['optintoken'])
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('login: user not confirmed yet.');
			}

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('Your registration is not confirmed yet. Please check your e-mails and use the confirmation link.'));
			}
		
			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		$user->login();

		$redirect = $this->getRedirectDestination($userdata['userrole']);

		return $response->withHeader('Location', $this->routeParser->urlFor($redirect))->withStatus(302);
	}

	# login a user with valid authcode
	public function loginWithAuthcode(Request $request, Response $response)
	{
        $input 			= $request->getParsedBody();
		$validation		= new Validation();
		$securitylog 	= $this->settings['securitylog'] ?? false;

		if($validation->authcode($input) !== true)
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('login: invalid verification code format');
			}

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('Invalid verification code format, please try again.'));
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}
		
		$user = new User();

		if(!$user->setUserWithPassword($input['username']))
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('login: user not found');
			}

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('Wrong password or username, please try again.'));
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		$userdata 		= $user->getUserData();

		# the email verification code is only accepted if the password stage was
		# successfully completed in this session on this device within the last 5 minutes
		if(!$this->hasValidPendingAuth($userdata['username'] ?? ''))
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('login: verification code submitted without successful password verification.');
			}

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('The verification was wrong or outdated, please start again.'));
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		# slow down brute force attempts
		usleep(300000);

		$attempts = $userdata['authcodeattempts'] ?? 0;
		$locked   = $userdata['authcodelocked'] ?? 0;

		# cooldown expired after 15 minutes
		if($attempts >= 5 && $locked && (time() - $locked > 900))
		{
			$attempts = 0;
			$user->setValue('authcodeattempts', 0);
			$user->setValue('authcodelocked', 0);
			$user->updateUser();
		}

		if($attempts >= 5)
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('login: too many verification code attempts');
			}

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('The verification was wrong or outdated, please start again.'));
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		if(isset($userdata['optintoken']) && $userdata['optintoken'])
		{
		    if($securitylog)
		    {
		        \Typemill\Static\Helpers::addLogEntry('login: user not confirmed yet.');
		    }

		    if($this->c->get('flash'))
		    {
		        $this->c->get('flash')->addMessage('error', Translations::translate('Your registration is not confirmed yet.'));
		    }

		    return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		$authcodevalue 	= $input['authcode'] ?? '';
		$validAuthData 	= $this->validateAuthcode($userdata, $authcodevalue);

		if(!$validAuthData)
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('login: verification code wrong or outdated.');
			}

			$user->setValue('authcodeattempts', $attempts + 1);
			if(($attempts + 1) >= 5)
			{
				$user->setValue('authcodelocked', time());
			}
			$user->updateUser();

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('The verification was wrong or outdated, please start again.'));
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		# reset attempts and lockout on success
		$user->setValue('authcodeattempts', 0);
		$user->setValue('authcodelocked', 0);

		# update authcode lastValidation and store
		$user->setValue('authcodedata', $validAuthData);		

		# add the device fingerprint if not set yet
		$fingerprints 	= $userdata['fingerprints'] ?? [];
		$fingerprint 	= $this->generateDeviceFingerprint();
		if(!in_array($fingerprint, $fingerprints))
		{
			$fingerprints[] = $fingerprint;
			$user->setValue('fingerprints', $fingerprints);
		}

		# update userdata
		$user->updateUser();

		# the pending 2FA state is one-time: consume it before the session is established
		unset($_SESSION['authpending']);

		$user->login();

		$redirect = $this->getRedirectDestination($userdata['userrole']);

		return $response->withHeader('Location', $this->routeParser->urlFor($redirect))->withStatus(302);
	}

	public function loginlink(Request $request, Response $response, $args)
	{
        $input 			= $request->getQueryParams();
		$validation		= new Validation();
		$securitylog 	= $this->settings['securitylog'] ?? false;

		if(!isset($this->settings['loginlink']) OR !$this->settings['loginlink'])
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('loginlink: not activated');
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		# optionally check trusted ips and hosts
		$trustedReferrers = $this->settings['trustedloginreferrer'] ?? false;
		if($trustedReferrers && is_string($trustedReferrers) && $trustedReferrers !== '')
		{
		    $trustedLogin 	= array_filter(array_map('trim', explode(',', $trustedReferrers)), 'strlen');
			if (
				empty($trustedLogin)
			)
			{
				if($securitylog)
				{
					\Typemill\Static\Helpers::addLogEntry('loginlink: input in trusted referrers not valid');
				}

				return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
			}

		    $ipAddress  	= $_SERVER['HTTP_X_FORWARDED_FOR'] ?? $_SERVER['REMOTE_ADDR'] ?? null;
		    $referrer   	= $_SERVER['HTTP_REFERER'] ?? null;
			if(!$ipAddress && !$referrer)
			{
				if($securitylog)
				{
					\Typemill\Static\Helpers::addLogEntry('loginlink: we could not identify HTTP_X_FORWARDED_FOR, REMOTE_ADDR, OR HTTP_REFERER.');
				}

				return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);				
			}

			if (
		        !in_array($ipAddress, $trustedLogin)
		        && !in_array(parse_url($referrer, PHP_URL_HOST), $trustedLogin)
			)
			{
				if($securitylog)
				{
					\Typemill\Static\Helpers::addLogEntry('loginlink: remote address is not a trusted ip or host');
				}

				return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
			}
		}

		if($validation->signin($input) !== true)
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('loginlink: invalid data');
			}

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('Wrong password or username, please try again.'));
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}
		
		$user = new User();

		if(!$user->setUserWithPassword($input['username']))
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('loginlink: user not found');
			}

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('Wrong password or username, please try again.'));
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		$userdata 		= $user->getUserData();

		if($userdata['userrole'] != 'guest')
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('loginlink: user has not a member role. Only members can use loginlinks.');
			}

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('User is not a member.'));
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);			
		}

		if(!isset($userdata['linkaccess']) OR ($userdata['linkaccess'] !== true))
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('loginlink: loginlink for user ' . $userdata['username'] . ' is not activated.');
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);			
		}

		if($userdata && !password_verify($input['password'], $userdata['password']))
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('login: wrong password');
			}

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('Wrong password or username, please try again.'));
			}

			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		# check if user has confirmed the account 
		if(isset($userdata['optintoken']) && $userdata['optintoken'])
		{
			if($securitylog)
			{
				\Typemill\Static\Helpers::addLogEntry('login: user not confirmed yet.');
			}

			if($this->c->get('flash'))
			{
				$this->c->get('flash')->addMessage('error', Translations::translate('Your registration is not confirmed yet. Please check your e-mails and use the confirmation link.'));
			}
		
			return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
		}

		$user->login();

		$redirect = $this->getRedirectDestination($userdata['userrole']);

		return $response->withHeader('Location', $this->routeParser->urlFor($redirect))->withStatus(302);
	}

	private function getRedirectDestination(string $userrole)
	{
		# decide where to redirect after login, configurable in settings -> system.yaml
		$redirect 	= 'home';
		$acl 		= $this->c->get('acl');
		if($acl->hasRole($userrole))
		{
			if($acl->isAllowed($userrole, 'system', 'read'))
			{
				# defaults to content editor
				$redirect = 'content';
				if(isset($this->settings['redirectadminrights']) && $this->settings['redirectadminrights'])
				{
					$redirect = $this->settings['redirectadminrights'];
				}
			}
			elseif($acl->isAllowed($userrole, 'content', 'read'))
			{
				# defaults to content editor
				$redirect = 'content';
				if(isset($this->settings['redirectcontentrights']) && $this->settings['redirectcontentrights'])
				{
					$redirect = $this->settings['redirectcontentrights'];
				}
			}
			elseif($acl->isAllowed($userrole, 'account', 'read'))
			{
				$redirect = 'user.account';
				if(isset($this->settings['redirectaccountrights']) && $this->settings['redirectaccountrights'])
				{
					$redirect = $this->settings['redirectaccountrights'];
				}
			}

			if($redirect == 'content')
			{
				$editor = (isset($this->settings['editor']) && $this->settings['editor'] == 'visual') ? 'visual' : 'raw';
				$redirect = 'content.' . $editor;
			}
		}

		return $redirect;
	}

	# log out a user
	public function logout(Request $request, Response $response)
	{
		\Typemill\Static\Session::stopSession();

		return $response->withHeader('Location', $this->routeParser->urlFor('auth.show'))->withStatus(302);
	}

	protected function getAuthPageSettings(): array
	{
		return [
			'authpagebgcolor'        => Validation::colorOrDefault($this->settings['authpagebgcolor'] ?? null, '#0d9488'),
			'authpagetextcolor'      => Validation::colorOrDefault($this->settings['authpagetextcolor'] ?? null, '#ffffff'),
			'authpagerightside'      => $this->settings['authpagerightside'] ?? true,
			'authpagerightbg'        => Validation::colorOrDefault($this->settings['authpagerightbg'] ?? null, '#ffffff'),
			'authpagerighttextcolor' => Validation::colorOrDefault($this->settings['authpagerighttextcolor'] ?? null, '#000000'),
			'authpagerightcontent'   => $this->settings['authpagerightcontent'] ?? '',
			'authpagestacked'        => $this->settings['authpagestacked'] ?? false,
		];
	}

	#############
	# AUTHCODE  #
	#############

	# format is 'value:timeGenerated:timeLastValidated'
    # authcodedata: '38251:1705000992:1705001041'
    # fingerprints:
    # - 0f5113d4a2b4751f15a2ed787145978e
    # - 6968aacfd1b6ccd3f9faa5db8260ebc5

	# check if user should see authcode page
	private function showAuthcodePage($user, $userdata)
	{
		if(!$this->isAuthcodeActive($this->settings))
		{
			# do not show authcode screen
			return false;
		}

		# get device fingerprint because authcode is only valid for a specific device
		$fingerprint = $this->generateDeviceFingerprint();

		# if authcode is not valid or device not registered yet
		if(
			!$this->hasValidAuthCode($userdata)
			OR
			!$this->findDeviceFingerprint($fingerprint, $userdata)
		)
		{
			$attempts = $userdata['authcodeattempts'] ?? 0;
			$locked   = $userdata['authcodelocked'] ?? 0;

			# account is locked due to too many failed attempts
			if($attempts >= 5 && $locked && (time() - $locked <= 900))
			{
				# show authcode screen but do not generate a new code or send email
				return true;
			}

			# cooldown expired, clear lockout before generating a new code
			if($attempts >= 5 && $locked && (time() - $locked > 900))
			{
				$user->setValue('authcodeattempts', 0);
				$user->setValue('authcodelocked', 0);
				$user->updateUser();
			}

			# generate new authcode
			$authcodevalue 	= $this->generateAuthcodeValue();

			# update authcode and fingerprint in userdata
			$this->storeNewAuthcode($authcodevalue, $fingerprint, $user);
			
			# send mail
			$this->sendAuthcodeToUser($authcodevalue, $userdata);

			# show authcode screen
			return true;
		}

		# if authcode and fingerprint are valid, dont show authcode screen
		return false;
	}

	private function isAuthcodeActive($settings)
	{
		if(
			isset($settings['authcode']) &&
			$settings['authcode'] &&
			isset($settings['mailfrom']) &&
			filter_var($settings['mailfrom'], FILTER_VALIDATE_EMAIL)
		)
		{
			return true;
		}

		return false;
	}

	# mark in the session that the password stage was passed for this username on this device
	private function setPendingAuth(string $username)
	{
		$_SESSION['authpending'] = [
			'username' 		=> $username,
			'fingerprint' 	=> $this->generateDeviceFingerprint(),
			'time' 			=> time(),
		];
	}

	# check the pending 2FA state: must exist, match username and device fingerprint, and be fresh (5 minutes)
	private function hasValidPendingAuth(string $username)
	{
		$pending = $_SESSION['authpending'] ?? false;

		if(!$pending || !is_array($pending))
		{
			return false;
		}

		if(($pending['username'] ?? null) !== $username)
		{
			return false;
		}

		if(($pending['fingerprint'] ?? null) !== $this->generateDeviceFingerprint())
		{
			return false;
		}

		if(time() - ($pending['time'] ?? 0) > 300)
		{
			return false;
		}

		return true;
	}

	# remove any stored authcode, so no valid code exists (used after a wrong password)
	private function invalidateAuthcode($user)
	{
		$userdata = $user->getUserData();

		if(isset($userdata['authcodedata']) && $userdata['authcodedata'])
		{
			$user->unsetValue('authcodedata');
			$user->updateUser();
		}
	}

	private function validateAuthcode($userdata, $authcode)
	{
	    $authcodedata = $userdata['authcodedata'] ?? false;

	    if(!$authcodedata)
	    {
	        return false;
	    }

		$authcodedata 	= explode(":", $authcodedata);
	    $aValue     	= $authcodedata[0] ?? false;
	    $aGenerated 	= $authcodedata[1] ?? false;
	    $aValidated 	= $authcodedata[2] ?? false;

		if(!ctype_digit($aValue) || !ctype_digit($aGenerated) || !ctype_digit($aValidated))
		{
		    return false;
		}

	    $now = time();

	    # already used → reject
	    if($aValidated > 0)
	    {
	        return false;
	    }

	    # expired (older than 5 minutes) → reject
	    if($now - (60 * 5) > $aGenerated)
	    {
	        return false;
	    }

	    # wrong code → reject
	    if($aValue !== $authcode)
	    {
	        return false;
	    }

	    # mark as used (only update validated timestamp)
	    return $aValue . ':' . $aGenerated . ':' . $now;
	}

	private function hasValidAuthcode($userdata)
	{
		$authcodedata = $userdata['authcodedata'] ?? false;

		# user has no stored authcode yet
		if(!$authcodedata)
		{
			return false;
		}

		$authcodedata 	= explode(":", $authcodedata);
	    $aValue     	= $authcodedata[0] ?? false;
	    $aGenerated 	= $authcodedata[1] ?? false;
	    $aValidated 	= $authcodedata[2] ?? false;

		if(!ctype_digit($aValue) || !ctype_digit($aGenerated) || !ctype_digit($aValidated))
		{
		    return false;
		}

		# check if last validation is older than 24 hours
		$now 			= time();
		$lastValidation	= 60 * 60 * 24;
		if($now - $lastValidation > $aValidated)
		{
			return false;
		}
		
		return true;
	}

	private function generateAuthcodeValue()
	{
		return random_int(100000, 999999);
	}

	private function storeNewAuthcode($authcodevalue, $fingerprint, $user)
	{
	    $userdata 		= $user->getUserData();
	    $fingerprints 	= $userdata['fingerprints'] ?? [];
		if(!in_array($fingerprint, $fingerprints))
		{
		    $fingerprints[] = $fingerprint;
		}

	    $user->setValue('fingerprints', $fingerprints);

		$generated 		= time();
		$lastValidated 	= 0; # not validated yet

		$user->setValue(
			'authcodedata',
			$authcodevalue .
			':' . $generated .
			':' . $lastValidated
		);

		$user->updateUser();

		# slow down rapid code cycling
		usleep(200000);
	}

	private function sendAuthcodeToUser($authcodevalue, $userdata)
	{
		$mail 			= new Mail($this->settings);

		$subject 		= Translations::translate('Your Typemill verification code');

		$message		= Translations::translate('Dear user') . ',<br><br>';
		$message		.= Translations::translate('Someone tried to log in to your Typemill website and we want to make sure it is you. Enter the following verification code to finish your login. The code will be valid for 5 minutes.');
		$message 		.= '<br><br>' . $authcodevalue . '<br><br>';
		$message		.= Translations::translate('If you did not make this login attempt, please reset your password immediately.');

		$send 			= $mail->send($userdata['email'], $subject, $message);

		if(!$send)
		{
			return false;
			
			$authtitle 		= Translations::translate('Error sending email');
			$authtext 		= Translations::translate('We could not send the email with the verification code to your address. Reason: ') . $mail->error;
		}

		return true;
	}

	# create a simple device fingerprint
	private function generateDeviceFingerprint()
	{
		$userAgent 		= $_SERVER['HTTP_USER_AGENT'];
		$ipAddress 		= $_SERVER['REMOTE_ADDR'];
		$acceptLanguage = isset($_SERVER['HTTP_ACCEPT_LANGUAGE']) ? $_SERVER['HTTP_ACCEPT_LANGUAGE'] : '';
	    
		$fingerprint 	= md5($userAgent . $ipAddress . $acceptLanguage);
	    
	    return $fingerprint;
	}

	# search for fingerprints
	private function findDeviceFingerprint($fingerprint, $userdata)
	{
		if(!isset($userdata['fingerprints']) or empty($userdata['fingerprints']))
		{
			return false;
		}

		if(!in_array($fingerprint, $userdata['fingerprints']))
		{
			return false;
		}

		return true;
	}
}